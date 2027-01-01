package ai.phoenix.mobile;

import android.app.*;
import android.app.job.*;
import android.content.*;
import android.os.*;
import org.json.*;

/** One opt-in, expiring alert. Never starts a call or reads from the microphone. */
public final class ReplyWatch extends JobService {
    private static final int ID=1401;
    private static final String CHANNEL="phoenix-replies";
    private volatile JobParameters running;
    static long latest(JSONArray rows){
        long last=0;
        if(rows!=null)for(int i=0;i<rows.length();i++){
            JSONObject row=rows.optJSONObject(i);
            if(row!=null)last=Math.max(last,row.optLong("seq"));
        }
        return last;
    }
    static boolean hasReply(JSONObject snapshot,long after){
        if(!"idle".equals(snapshot.optString("status")))return false;
        JSONArray rows=snapshot.optJSONArray("messages");
        if(rows==null)return false;
        for(int i=rows.length()-1;i>=0;i--){
            JSONObject row=rows.optJSONObject(i);
            if(row==null||row.optLong("seq")<=after)continue;
            String role=row.optString("role");
            if("assistant".equals(role)||"delivery".equals(role))return true;
        }
        return false;
    }
    static boolean enabled(SharedPreferences prefs){return !LocalNoticeService.enabled(prefs)&&prefs.getLong("watchUntil",0)>System.currentTimeMillis();}
    static void cancel(Context ctx){
        ctx.getSharedPreferences("private",0).edit().remove("watchUntil").remove("watchAfter").apply();
        ctx.getSystemService(JobScheduler.class).cancel(ID);
        ctx.getSystemService(NotificationManager.class).cancel(ID);
    }
    static boolean arm(Context ctx,long after){
        SharedPreferences prefs=ctx.getSharedPreferences("private",0);
        NotificationManager manager=ctx.getSystemService(NotificationManager.class);
        if(!prefs.contains("target")||!manager.areNotificationsEnabled())return false;
        Channel.shared(prefs);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL,MobileLocale.text("Respuestas de Finix"),NotificationManager.IMPORTANCE_DEFAULT));
        if(manager.getNotificationChannel(CHANNEL).getImportance()==NotificationManager.IMPORTANCE_NONE)return false;
        prefs.edit().putLong("watchAfter",after).putLong("watchUntil",System.currentTimeMillis()+43200000L).apply();
        JobInfo job=new JobInfo.Builder(ID,new ComponentName(ctx,ReplyWatch.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(30000)
            .setBackoffCriteria(60000,JobInfo.BACKOFF_POLICY_LINEAR).build();
        try{if(ctx.getSystemService(JobScheduler.class).schedule(job)==JobScheduler.RESULT_SUCCESS)return true;}
        catch(RuntimeException ignored){}
        cancel(ctx);return false;
    }
    @Override public boolean onStartJob(JobParameters params){
        EmbeddedTailnet.initialize(this);
        SharedPreferences prefs=getSharedPreferences("private",0);
        if(!enabled(prefs)||!prefs.contains("target"))return false;
        if(CallService.ownsPolling()){
            new Handler(Looper.getMainLooper()).post(()->jobFinished(params,true));
            return true;
        }
        long after=prefs.getLong("watchAfter",Long.MAX_VALUE),until=prefs.getLong("watchUntil",0);
        running=params;
        new Thread(()->{
            boolean received=false,denied=false;
            try{received=hasReply(Channel.shared(prefs).request("session.read",null),after);}
            catch(Channel.AccessRejected ex){denied=true;}
            catch(Exception offline){}
            boolean ready=received,invalid=denied;
            new Handler(Looper.getMainLooper()).post(()->{
                if(running!=params)return;
                running=null;
                if(!enabled(prefs)||until!=prefs.getLong("watchUntil",0)){jobFinished(params,false);return;}
                if(!ready&&!invalid){jobFinished(params,true);return;}
                prefs.edit().remove("watchAfter").remove("watchUntil").apply();
                if(ready){
                    getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL,MobileLocale.text("Respuestas de Finix"),NotificationManager.IMPORTANCE_DEFAULT));
                    PendingIntent open=PendingIntent.getActivity(this,ID,new Intent(this,MainActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE);
                    Notification n=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info)
                        .setContentTitle("Finix").setContentText(MobileLocale.text("Tienes una respuesta en PHOENIX."))
                        .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setContentIntent(open).build();
                    try{getSystemService(NotificationManager.class).notify(ID,n);}catch(SecurityException ignored){}
                }
                jobFinished(params,false);
            });
        },"phoenix-reply-watch").start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params){
        if(running==params)running=null;
        return enabled(getSharedPreferences("private",0));
    }
}
