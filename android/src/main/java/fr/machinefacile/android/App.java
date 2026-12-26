package fr.machinefacile.android;

import android.app.Application;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import org.json.JSONObject;

public final class App extends Application {
    public void onCreate() {
        super.onCreate();
        configure(Push.prefs(this).getString("config",""));
    }
    boolean configure(String text) {
        try {
            JSONObject config = new JSONObject(text);
            String app = config.getString("appId");
            if (!app.startsWith("1:783528542331:android:")) return false;
            if (FirebaseApp.getApps(this).isEmpty()) {
                FirebaseOptions options = new FirebaseOptions.Builder()
                    .setProjectId("machinefacile-d94c9")
                    .setGcmSenderId("783528542331")
                    .setApplicationId(app)
                    .setApiKey(config.getString("apiKey")).build();
                FirebaseApp.initializeApp(this, options);
                Push.prefs(this).edit().putString("config",text).apply();
            }
            return true;
        } catch (Exception e) { return false; }
    }
}
