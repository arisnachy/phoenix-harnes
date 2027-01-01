package ai.phoenix.mobile;

import android.app.*;
import android.app.job.*;
import android.content.*;
import android.os.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import org.json.*;

/** Opt-in periodic sync of a signed minimal cursor, never message bodies or audio. */
public final class NativeNoticeWatch extends JobService {
    private static final int ID=1402;
    private static final String CHANNEL="phoenix-native-notices", ENABLED="nativeNoticeEnabled",
        BINDING="nativeNoticeBinding", AFTER="nativeNoticeAfter", CONTACT="nativeNoticeLastContact";
    private static volatile boolean foreground;
    private volatile JobParameters running;
    static void foreground(boolean value){foreground=value;}
    static boolean enabled(SharedPreferences prefs){return !LocalNoticeService.enabled(prefs)&&prefs.getBoolean(ENABLED,false);}
    static long lastContact(SharedPreferences prefs){return prefs.getLong(CONTACT,0);}
    private static String binding(SharedPreferences prefs){
        String target=prefs.getString("target","");
        if(target.isEmpty())return "";
        try{return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256")
            .digest(target.getBytes(StandardCharsets.UTF_8)));}
        catch(Exception unavailable){return "";}
    }
    private static long cursor(JSONObject snapshot){
        if(snapshot.optBoolean("deleted"))return -1;
        String status=snapshot.optString("status");
        if(!"idle".equals(status)&&!"running".equals(status))return -1;
        Object value=snapshot.opt("latestNativeNoticeSeq");
        if(!(value instanceof Number))return -1;
        double number=((Number)value).doubleValue();
        return number>=0&&number<=9007199254740991L&&number==Math.floor(number)?(long)number:-1;
    }
    private static JSONObject read(SharedPreferences prefs)throws Exception{
        return Channel.shared(prefs).request(new JSONObject().put("kind","session.read").put("noticesOnly",true));
    }
    private static boolean notificationsAvailable(Context ctx){
        Channel.shared(ctx.getSharedPreferences("private",0));
        NotificationManager manager=ctx.getSystemService(NotificationManager.class);
        if(!manager.areNotificationsEnabled())return false;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL,MobileLocale.text("Avisos de Finix"),NotificationManager.IMPORTANCE_LOW));
        NotificationChannel channel=manager.getNotificationChannel(CHANNEL);
        return channel!=null&&channel.getImportance()!=NotificationManager.IMPORTANCE_NONE;
    }
    static void cancel(Context ctx){
        SharedPreferences prefs=ctx.getSharedPreferences("private",0);
        prefs.edit().remove(ENABLED).remove(BINDING).remove(AFTER).remove(CONTACT).commit();
        ctx.getSystemService(JobScheduler.class).cancel(ID);
        ctx.getSystemService(NotificationManager.class).cancel(ID);
    }
    /** Called on the Activity worker only after explicit opt-in. No history replay. */
    static boolean arm(Context ctx){
        SharedPreferences prefs=ctx.getSharedPreferences("private",0);
        String identity=binding(prefs);
        if(identity.isEmpty()||CallService.ownsPolling()||!notificationsAvailable(ctx))return false;
        try{
            long latest=cursor(read(prefs));
            if(latest<0||!identity.equals(binding(prefs)))return false;
            if(!prefs.edit().putBoolean(ENABLED,true).putString(BINDING,identity).putLong(AFTER,latest)
                .putLong(CONTACT,System.currentTimeMillis()).commit())return false;
            if(ensureScheduled(ctx))return true;
        }catch(Exception unavailable){}
        cancel(ctx);return false;
    }
    /** Repair a missing periodic job after an APK upgrade, without replay or an extra read. */
    static boolean ensureScheduled(Context ctx){
        SharedPreferences prefs=ctx.getSharedPreferences("private",0);
        if(!enabled(prefs)||binding(prefs).isEmpty()||!notificationsAvailable(ctx))return false;
        try{
            JobScheduler scheduler=ctx.getSystemService(JobScheduler.class);
            if(scheduler.getPendingJob(ID)!=null)return true;
            JobInfo job=new JobInfo.Builder(ID,new ComponentName(ctx,NativeNoticeWatch.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(15*60*1000L)
                .setPersisted(true).setBackoffCriteria(60000,JobInfo.BACKOFF_POLICY_LINEAR).build();
            return scheduler.schedule(job)==JobScheduler.RESULT_SUCCESS;
        }catch(RuntimeException unavailable){return false;}
    }
    private static NativeNoticePolicy.Decision decision(SharedPreferences prefs,String identity,long latest,boolean visible){
        return NativeNoticePolicy.decide(enabled(prefs),identity.equals(prefs.getString(BINDING,"")),
            prefs.getLong(AFTER,-1),latest,visible);
    }
    private static boolean advance(SharedPreferences prefs,String identity,long latest){
        return prefs.edit().putString(BINDING,identity).putLong(AFTER,latest)
            .putLong(CONTACT,System.currentTimeMillis()).commit();
    }
    /** Ordinary foreground polling already obtained this reply; no second network read. */
    static void observe(Context ctx,JSONObject snapshot){
        SharedPreferences prefs=ctx.getSharedPreferences("private",0);
        if(!enabled(prefs))return;
        String identity=binding(prefs);long latest=cursor(snapshot);
        if(identity.isEmpty()||latest<0)return;
        boolean shown=false;JSONArray rows=snapshot.optJSONArray("messages");
        if(rows!=null)for(int i=0;i<rows.length();i++){
            JSONObject row=rows.optJSONObject(i);
            if(row!=null&&row.optLong("seq",-1)==latest&&"assistant".equals(row.optString("role"))){shown=true;break;}
        }
        NativeNoticePolicy.Decision result=decision(prefs,identity,latest,shown);
        if(result==NativeNoticePolicy.Decision.BASELINE||result==NativeNoticePolicy.Decision.SEEN){
            if(advance(prefs,identity,latest))ctx.getSystemService(NotificationManager.class).cancel(ID);
        }else{
            if(NativeNoticePolicy.shouldDismiss(true,identity.equals(prefs.getString(BINDING,"")),prefs.getLong(AFTER,-1),latest,shown))
                ctx.getSystemService(NotificationManager.class).cancel(ID);
            if(System.currentTimeMillis()-lastContact(prefs)>60000) prefs.edit().putLong(CONTACT,System.currentTimeMillis()).apply();
        }
    }
    private void publishNotice(){
        if(!notificationsAvailable(this))return;
        PendingIntent open=PendingIntent.getActivity(this,ID,new Intent(this,MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE);
        Notification n=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Finix").setContentText(MobileLocale.text("Tienes un aviso en PHOENIX."))
            .setVisibility(Notification.VISIBILITY_SECRET).setOnlyAlertOnce(true)
            .setAutoCancel(true).setContentIntent(open).build();
        getSystemService(NotificationManager.class).notify(ID,n);
    }
    @Override public boolean onStartJob(JobParameters params){
        EmbeddedTailnet.initialize(this);
        SharedPreferences prefs=getSharedPreferences("private",0);
        String identity=binding(prefs);
        if(!enabled(prefs)||identity.isEmpty()||foreground||CallService.ownsPolling()||!notificationsAvailable(this))return false;
        running=params;
        new Thread(()->{
            long latest=-1;
            try{latest=cursor(read(prefs));}catch(Exception offline){}
            long result=latest;
            new Handler(Looper.getMainLooper()).post(()->{
                if(running!=params)return;
                running=null;
                if(!enabled(prefs)||!identity.equals(binding(prefs))||foreground||CallService.ownsPolling()){
                    jobFinished(params,false);return;
                }
                if(result<0){jobFinished(params,true);return;}
                NativeNoticePolicy.Decision action=decision(prefs,identity,result,false);
                if(action==NativeNoticePolicy.Decision.BASELINE&&!advance(prefs,identity,result)){
                    jobFinished(params,true);return;
                }
                else if(action==NativeNoticePolicy.Decision.ALERT){
                    try{
                        if(!notificationsAvailable(this)){jobFinished(params,true);return;}
                        // Stable notification ID and only-alert-once make interrupted retries replace the card.
                        publishNotice();
                        if(!advance(prefs,identity,result)){jobFinished(params,true);return;}
                    }catch(SecurityException denied){jobFinished(params,true);return;}
                }else prefs.edit().putLong(CONTACT,System.currentTimeMillis()).apply();
                jobFinished(params,false);
            });
        },"phoenix-native-notices").start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params){
        if(running==params)running=null;
        return enabled(getSharedPreferences("private",0));
    }
}
