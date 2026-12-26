package fr.machinefacile.android;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.webkit.*;
import android.widget.Toast;
import com.google.firebase.messaging.FirebaseMessaging;
import org.json.JSONObject;
import java.util.UUID;
import java.io.*;
import java.util.stream.Collectors;

public final class MainActivity extends Activity {
    static final String SITE="https://machinefacile-d94c9.web.app";
    WebView web;
    WebMessagePort port;
    SharedPreferences prefs;
    boolean waiting, configured;
    final BroadcastReceiver refreshed=new BroadcastReceiver(){
        public void onReceive(Context c,Intent i){sync(false);}
    };
    boolean trusted(Uri u){return "https".equals(u.getScheme()) && "machinefacile-d94c9.web.app".equals(u.getAuthority());}
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        prefs=Push.prefs(this);
        if(!prefs.contains("install")) prefs.edit().putString("install",UUID.randomUUID().toString()).apply();
        Push.channel(this);
        web=new WebView(this);
        web.setOnApplyWindowInsetsListener((v,i)->{
            v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),
                i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom()); return i;
        });
        setContentView(web);
        WebSettings s=web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false); s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient(){
            public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r){
                if(!r.isForMainFrame()) return false;
                Uri u=r.getUrl();
                if(trusted(u))return false;
                if("https".equals(u.getScheme()))try{startActivity(new Intent(Intent.ACTION_VIEW,u));}
                catch(ActivityNotFoundException e){Toast.makeText(MainActivity.this,"Navigateur indisponible",Toast.LENGTH_LONG).show();}
                return true;
            }
            public void onPageStarted(WebView w,String url,android.graphics.Bitmap icon){disconnect();}
            public void onReceivedError(WebView w,WebResourceRequest r,WebResourceError e){
                if(r.isForMainFrame()&&!isFinishing()) new AlertDialog.Builder(MainActivity.this)
                    .setMessage("Connexion impossible. Vérifiez votre accès Internet.")
                    .setPositiveButton("Réessayer",(d,x)->web.loadUrl(SITE+"/")).show();
            }
            public void onPageFinished(WebView w,String url){
                if(!trusted(Uri.parse(url)) || port!=null) return;
                String code;
                try(BufferedReader br=new BufferedReader(new InputStreamReader(getAssets().open("bridge.js")))){
                    code=br.lines().collect(Collectors.joining("\n"));
                }catch(IOException e){return;}
                w.evaluateJavascript(code, ignored->{
                    if(port!=null || isDestroyed() || !url.equals(w.getUrl())) return;
                    WebMessagePort[] pair=w.createWebMessageChannel();
                    port=pair[0];
                    port.setWebMessageCallback(new WebMessagePort.WebMessageCallback(){
                        public void onMessage(WebMessagePort p,WebMessage m){
                            if(p!=port)return;
                            if(m.getData().startsWith("{")){
                                configured=((App)getApplication()).configure(m.getData());
                                if(configured)sync(true);
                                else p.postMessage(new WebMessage("error"));
                                return;
                            }
                            switch(m.getData()){
                                case "enable":sync(true);break;
                                case "sync":sync(false);break;
                                case "disable":
                                    prefs.edit().remove("session").apply();
                                    getSystemService(NotificationManager.class).cancelAll();break;
                            }
                        }
                    });
                    w.postWebMessage(new WebMessage("mf-native",new WebMessagePort[]{pair[1]}),Uri.parse(SITE));
                });
            }
        });
        IntentFilter filter=new IntentFilter(getPackageName()+".TOKEN");
        if(Build.VERSION.SDK_INT>=33)registerReceiver(refreshed,filter,RECEIVER_NOT_EXPORTED);
        else registerReceiver(refreshed,filter);
        web.loadUrl(SITE+"/");
    }
    void sync(boolean ask){
        if(!configured || port==null || waiting || (!ask && !prefs.contains("session")))return;
        if(Build.VERSION.SDK_INT>=33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=0){
            if(ask){ waiting=true; requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},7); }
            else port.postMessage(new WebMessage("blocked"));
            return;
        }
        NotificationManager n=getSystemService(NotificationManager.class);
        if(!n.areNotificationsEnabled() || n.getNotificationChannel(Push.CHANNEL).getImportance()==0){
            port.postMessage(new WebMessage("blocked"));
            if(ask) startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,getPackageName()));
            return;
        }
        if(!prefs.contains("session"))prefs.edit().putString("session",UUID.randomUUID().toString()).apply();
        String session=prefs.getString("session","");
        WebMessagePort endpoint=port;
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(t->{
            if(endpoint!=port || !session.equals(prefs.getString("session",""))) return;
            if(!t.isSuccessful()){endpoint.postMessage(new WebMessage("error"));return;}
            try{
                endpoint.postMessage(new WebMessage(new JSONObject().put("installation",prefs.getString("install",""))
                    .put("session",session).put("token",t.getResult()).toString()));
            }catch(org.json.JSONException e){endpoint.postMessage(new WebMessage("error"));}
        });
    }
    public void onRequestPermissionsResult(int code,String[] p,int[] grants){
        super.onRequestPermissionsResult(code,p,grants);
        if(code!=7)return;
        waiting=false;
        if(grants.length>0&&grants[0]==0) sync(true);
        else if(port!=null)port.postMessage(new WebMessage("blocked"));
    }
    void disconnect(){configured=false;if(port!=null){port.close();port=null;}}
    protected void onResume(){super.onResume();sync(false);}
    protected void onPause(){CookieManager.getInstance().flush();super.onPause();}
    protected void onDestroy(){disconnect();unregisterReceiver(refreshed);web.destroy();super.onDestroy();}
    public void onBackPressed(){if(web.canGoBack())web.goBack();else super.onBackPressed();}
}
