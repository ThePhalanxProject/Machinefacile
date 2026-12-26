package fr.machinefacile.android;

import android.app.*;
import android.content.*;
import com.google.firebase.messaging.*;
import java.util.Map;

public final class Push extends FirebaseMessagingService {
    static final String CHANNEL = "laundry";
    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("alerts", MODE_PRIVATE); }
    static void channel(Context c) {
        NotificationChannel n = new NotificationChannel(CHANNEL,"Cycles et disponibilités",NotificationManager.IMPORTANCE_HIGH);
        n.enableVibration(true);
        c.getSystemService(NotificationManager.class).createNotificationChannel(n);
    }
    @Override public void onNewToken(String token) {
        // The authenticated app renews this binding on every resume.
        sendBroadcast(new Intent(getPackageName()+".TOKEN").setPackage(getPackageName()));
    }
    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String,String> m = message.getData();
        SharedPreferences p = prefs(this);
        String session = p.getString("session","");
        if(session.isEmpty() || !session.equals(m.get("session")) || m.get("tag")==null) return;
        try { if(Long.parseLong(m.get("expires")) < System.currentTimeMillis()) return; }
        catch(NumberFormatException invalid) { return; }
        channel(this);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if(!manager.areNotificationsEnabled()) return;
        String previous = p.getString("seen","");
        if(previous.contains("|"+m.get("tag")+"|")) return;
        PendingIntent open = PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP),PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this,CHANNEL).setSmallIcon(R.drawable.notice)
            .setContentTitle(m.get("title")).setContentText(m.get("body"))
            .setStyle(new Notification.BigTextStyle().bigText(m.get("body")))
            .setContentIntent(open).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setAutoCancel(true).setOnlyAlertOnce(true).build();
        manager.notify(m.get("tag"),1,n);
        p.edit().putString("seen","|"+m.get("tag")+"|"+previous.substring(0,Math.min(previous.length(),2000))).apply();
    }
}
