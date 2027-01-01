package ai.phoenix.mobile;

import android.app.*;
import android.app.job.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.*;

/** Optional direct device-to-Desktop message continuity; no push provider, private paired transport only. */
public final class LocalNoticeService extends Service {
    static final int JOB_ID=1403;
    private static final int SERVICE_ID=1404;
    private static final String LINK_CHANNEL="phoenix-local-link",REPLY_CHANNEL="phoenix-replies",NOTICE_CHANNEL="phoenix-native-notices";
    private static final String STOP="ai.phoenix.mobile.STOP_LOCAL_NOTICES",ENABLED="localNoticeEnabled",PREVIEW="localNoticePreview",
        BINDING="localNoticeBinding",NOTICE="localNoticeNotice",REPLY="localNoticeReply",DELIVERY="localNoticeDelivery",
        CONTACT="localNoticeLastContact",POSTED_ID="localNoticePostedId",POSTED_SEQ="localNoticePostedSeq";
    private static final Object LEDGER=new Object();
    private static final AtomicBoolean polling=new AtomicBoolean();
    private static volatile boolean foreground,alive,accessRejected;
    private ScheduledExecutorService timer;
    private int retrySeconds=5, consecutiveRejections;
    interface Guard{boolean active();}
    enum PollResult{OK,SKIP,RETRY,REJECTED}
    static SharedPreferences prefs(Context c){return c.getSharedPreferences("private",0);}
    static boolean enabled(SharedPreferences p){return p.getBoolean(ENABLED,false);}
    static boolean previews(SharedPreferences p){return p.getBoolean(PREVIEW,false);}
    static long lastContact(SharedPreferences p){return p.getLong(CONTACT,0);}
    static void setPreview(Context c,boolean preview){
        SharedPreferences p=prefs(c);synchronized(LEDGER){
            if(!enabled(p))return;int old=p.getInt(POSTED_ID,0);
            if(p.edit().putBoolean(PREVIEW,preview).remove(POSTED_ID).remove(POSTED_SEQ).commit()&&old!=0)manager(c).cancel(old);
        }
    }
    static boolean running(){return alive;}
    static boolean awaitingAuthorization(){return accessRejected;}
    static void foreground(boolean shown){foreground=shown;}
    static boolean backgroundAllowed(SharedPreferences p,String target){
        return enabled(p)&&!foreground&&!CallService.ownsPolling()&&!target.isEmpty()&&target.equals(p.getString("target",""));
    }
    private static String identity(String target){
        if(target.isEmpty())return "";
        try{return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256")
            .digest(target.getBytes(StandardCharsets.UTF_8)));}catch(Exception unavailable){return "";}
    }
    private static long seq(JSONObject snapshot,String field){
        Object value=snapshot.opt(field);if(!(value instanceof Number))return -1;
        double number=((Number)value).doubleValue();
        return number>=0&&number<=LocalNoticePolicy.MAX_SEQUENCE&&number==Math.floor(number)?(long)number:-1;
    }
    private static LocalNoticePolicy.Cursors cursors(JSONObject reply){
        if(reply.optBoolean("deleted")||!("idle".equals(reply.optString("status"))||"running".equals(reply.optString("status"))))return null;
        LocalNoticePolicy.Cursors result=new LocalNoticePolicy.Cursors(seq(reply,"latestNativeNoticeSeq"),seq(reply,"latestReplySeq"),seq(reply,"latestDeliverySeq"));
        return result.valid()?result:null;
    }
    private static LocalNoticePolicy.Cursors previous(SharedPreferences p){
        if(!p.contains(NOTICE)||!p.contains(REPLY)||!p.contains(DELIVERY))return null;
        LocalNoticePolicy.Cursors result=new LocalNoticePolicy.Cursors(p.getLong(NOTICE,-1),p.getLong(REPLY,-1),p.getLong(DELIVERY,-1));
        return result.valid()?result:null;
    }
    private static SharedPreferences.Editor addCursors(SharedPreferences.Editor e,String binding,LocalNoticePolicy.Cursors c){
        return e.putString(BINDING,binding).putLong(NOTICE,c.notice).putLong(REPLY,c.reply).putLong(DELIVERY,c.delivery)
            .putLong(CONTACT,System.currentTimeMillis());
    }
    private static NotificationManager manager(Context c){return c.getSystemService(NotificationManager.class);}
    private static void channels(Context c){
        Channel.shared(prefs(c)); // Restore the saved locale before creating channel names.
        NotificationManager m=manager(c);
        m.createNotificationChannel(new NotificationChannel(LINK_CHANNEL,MobileLocale.text("Conexión privada de PHOENIX"),NotificationManager.IMPORTANCE_LOW));
        m.createNotificationChannel(new NotificationChannel(REPLY_CHANNEL,MobileLocale.text("Respuestas de Finix"),NotificationManager.IMPORTANCE_DEFAULT));
        m.createNotificationChannel(new NotificationChannel(NOTICE_CHANNEL,MobileLocale.text("Avisos de Finix"),NotificationManager.IMPORTANCE_LOW));
    }
    private static boolean available(Context c,String channel){
        NotificationManager m=manager(c);NotificationChannel ch=m.getNotificationChannel(channel);
        return m.areNotificationsEnabled()&&ch!=null&&ch.getImportance()!=NotificationManager.IMPORTANCE_NONE;
    }
    private static boolean current(Context c,String target,Guard guard){return guard.active()&&backgroundAllowed(prefs(c),target);}
    static boolean ensureScheduled(Context c){
        if(!enabled(prefs(c)))return false;
        try{JobScheduler j=c.getSystemService(JobScheduler.class);if(j.getPendingJob(JOB_ID)!=null)return true;
            return j.schedule(new JobInfo.Builder(JOB_ID,new ComponentName(c,LocalNoticeJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(15*60*1000L).setPersisted(true)
                .setBackoffCriteria(60000,JobInfo.BACKOFF_POLICY_LINEAR).build())==JobScheduler.RESULT_SUCCESS;
        }catch(RuntimeException unavailable){return false;}
    }
    /** Called by an explicitly accepted setting, on the Activity worker; baseline before changing modes. */
    static boolean arm(Context c,boolean preview){
        SharedPreferences p=prefs(c);String target=p.getString("target",""),binding=identity(target);
        if(binding.isEmpty()||CallService.ownsPolling())return false;
        channels(c);if(!available(c,LINK_CHANNEL)||!available(c,REPLY_CHANNEL)&&!available(c,NOTICE_CHANNEL))return false;
        try{
            LocalNoticePolicy.Cursors latest=cursors(Channel.shared(p).notificationRequest(new JSONObject().put("kind","session.read").put("notificationsOnly",true),target,false));
            if(latest==null||!target.equals(p.getString("target","")))return false;
            synchronized(LEDGER){
                if(!target.equals(p.getString("target","")))return false;
                if(!addCursors(p.edit().putBoolean(ENABLED,true).putBoolean(PREVIEW,preview),binding,latest).commit())return false;
            }
            accessRejected=false;NativeNoticeWatch.cancel(c);ReplyWatch.cancel(c);ensureScheduled(c);return true;
        }catch(Exception unavailable){return false;}
    }
    static boolean start(Context c){
        if(!enabled(prefs(c))||!prefs(c).contains("target"))return false;
        channels(c);if(!available(c,LINK_CHANNEL))return false;
        try{c.startForegroundService(new Intent(c,LocalNoticeService.class));return true;}
        catch(RuntimeException unavailable){return false;}
    }
    static void cancel(Context c){
        SharedPreferences p=prefs(c);int posted;
        synchronized(LEDGER){
            posted=p.getInt(POSTED_ID,0);p.edit().remove(ENABLED).remove(PREVIEW).remove(BINDING).remove(NOTICE).remove(REPLY)
                .remove(DELIVERY).remove(CONTACT).remove(POSTED_ID).remove(POSTED_SEQ).commit();
        }
        accessRejected=false;c.getSystemService(JobScheduler.class).cancel(JOB_ID);if(posted!=0)manager(c).cancel(posted);
        c.stopService(new Intent(c,LocalNoticeService.class));
    }
    static JSONObject foregroundRead(SharedPreferences p)throws Exception{
        if(!enabled(p))return Channel.shared(p).request("session.read",null);
        try{return Channel.shared(p).request(new JSONObject().put("kind","session.read").put("includeNotificationCursor",true));}
        catch(Channel.AccessRejected oldHost){return Channel.shared(p).request("session.read",null);}
    }
    /** A foreground receipt consumes only rows actually presented by the chat. */
    static void observe(Context c,JSONObject snapshot){
        SharedPreferences p=prefs(c);if(!enabled(p))return;
        LocalNoticePolicy.Cursors latest=cursors(snapshot);String binding=identity(p.getString("target",""));
        if(latest==null||binding.isEmpty())return;
        int mask=0;boolean dismiss=false;JSONArray rows=snapshot.optJSONArray("messages");
        synchronized(LEDGER){
            if(!enabled(p)||!binding.equals(identity(p.getString("target",""))))return;
            accessRejected=false;
            long posted=p.getLong(POSTED_SEQ,0);
            if(rows!=null)for(int i=0;i<rows.length();i++){
                JSONObject row=rows.optJSONObject(i);if(row==null)continue;long s=row.optLong("seq",-1);String role=row.optString("role");
                if(!"assistant".equals(role)&&!"delivery".equals(role))continue;
                if(s==latest.notice)mask|=LocalNoticePolicy.NOTICE;if(s==latest.reply)mask|=LocalNoticePolicy.REPLY;
                if(s==latest.delivery)mask|=LocalNoticePolicy.DELIVERY;if(s>0&&s==posted)dismiss=true;
            }
            LocalNoticePolicy.Decision d=LocalNoticePolicy.decide(true,binding.equals(p.getString(BINDING,"")),previous(p),latest,mask,false);
            if(d.action==LocalNoticePolicy.Action.IGNORE){
                if(dismiss&&binding.equals(p.getString(BINDING,""))){int old=p.getInt(POSTED_ID,0);
                    if(p.edit().remove(POSTED_ID).remove(POSTED_SEQ).commit()&&old!=0)manager(c).cancel(old);}
                return;
            }
            SharedPreferences.Editor e=addCursors(p.edit(),binding,d.next);
            int old=p.getInt(POSTED_ID,0);if(dismiss||d.action==LocalNoticePolicy.Action.BASELINE)e.remove(POSTED_ID).remove(POSTED_SEQ);
            if(e.commit()&&(dismiss||d.action==LocalNoticePolicy.Action.BASELINE)&&old!=0)manager(c).cancel(old);
        }
    }
    private static PendingIntent open(Context c){return PendingIntent.getActivity(c,SERVICE_ID,new Intent(c,MainActivity.class)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE);}
    private static int postId(String binding,long sequence){return 100000+(int)((binding+":"+sequence).hashCode()&0x3fffffff);}
    private static void post(Context c,String channel,int id,String title,String preview){
        Notification publicNotice=new Notification.Builder(c,channel).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("PHOENIX").setContentText(MobileLocale.text("Tienes una novedad privada.")).setVisibility(Notification.VISIBILITY_PUBLIC).build();
        Notification n=new Notification.Builder(c,channel).setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(title)
            .setContentText(preview).setStyle(new Notification.BigTextStyle().bigText(preview)).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicNotice).setContentIntent(open(c)).setAutoCancel(true).setOnlyAlertOnce(true).build();
        manager(c).notify(id,n);
    }
    static PollResult pollOnce(Context c,Guard guard){
        SharedPreferences p=prefs(c);String target=p.getString("target",""),binding=identity(target);
        if(binding.isEmpty()||!current(c,target,guard)||!polling.compareAndSet(false,true))return PollResult.SKIP;
        boolean cursorAuthorized=false;
        try{
            channels(c);boolean notices=available(c,NOTICE_CHANNEL),replies=available(c,REPLY_CHANNEL);
            if(!notices&&!replies)return PollResult.SKIP;
            JSONObject snapshot=Channel.shared(p).notificationRequest(new JSONObject().put("kind","session.read").put("notificationsOnly",true),target,true);
            if(!current(c,target,guard))return PollResult.SKIP;
            cursorAuthorized=true;accessRejected=false;channels(c); // Refresh names after a verified locale update.
            if(snapshot.optBoolean("deleted")||snapshot.optBoolean("switched")){
                Channel.shared(p).replaceNotificationChat(snapshot,target);
                synchronized(LEDGER){int old=p.getInt(POSTED_ID,0);
                    if(p.edit().remove(POSTED_ID).remove(POSTED_SEQ).commit()&&old!=0)manager(c).cancel(old);}
                return PollResult.OK;
            }
            LocalNoticePolicy.Cursors latest=cursors(snapshot);if(latest==null)return PollResult.RETRY;
            LocalNoticePolicy.Decision decision;boolean preview;
            synchronized(LEDGER){
                if(!current(c,target,guard))return PollResult.SKIP;
                LocalNoticePolicy.Cursors prior=previous(p);boolean same=binding.equals(p.getString(BINDING,""));
                if(same&&prior!=null)latest=new LocalNoticePolicy.Cursors(notices?latest.notice:prior.notice,replies?latest.reply:prior.reply,replies?latest.delivery:prior.delivery);
                decision=LocalNoticePolicy.decide(true,same,prior,latest,0,true);preview=previews(p);
                if(decision.action==LocalNoticePolicy.Action.BASELINE){
                    int old=p.getInt(POSTED_ID,0);if(!addCursors(p.edit(),binding,decision.next).remove(POSTED_ID).remove(POSTED_SEQ).commit())return PollResult.RETRY;
                    if(old!=0)manager(c).cancel(old);return PollResult.OK;
                }
                if(decision.action!=LocalNoticePolicy.Action.ALERT){p.edit().putLong(CONTACT,System.currentTimeMillis()).apply();return PollResult.OK;}
            }
            long seq=decision.sequence;String kind=seq==latest.notice?"notice":seq==latest.delivery?"delivery":"reply";
            String title="notice".equals(kind)?MobileLocale.text("Finix · Aviso"):"delivery".equals(kind)?MobileLocale.text("Finix · Entrega"):"Finix";
            String channel="notice".equals(kind)?NOTICE_CHANNEL:REPLY_CHANNEL;
            String text=MobileLocale.text("Tienes una novedad en PHOENIX.");
            if(preview){
                JSONObject actual=Channel.shared(p).notificationRequest(new JSONObject().put("kind","session.read").put("notificationPreviewSeq",seq),target,true);
                String content=actual.optString("preview","");
                if(actual.optLong("seq",-1)!=seq||!kind.equals(actual.optString("kind"))||content.isEmpty()||content.length()>180)return PollResult.RETRY;
                text=content;
            }
            synchronized(LEDGER){
                if(!current(c,target,guard)||!binding.equals(p.getString(BINDING,""))||preview!=previews(p)||!available(c,channel))return PollResult.SKIP;
                LocalNoticePolicy.Decision check=LocalNoticePolicy.decide(true,true,previous(p),latest,0,true);
                if(check.action!=LocalNoticePolicy.Action.ALERT||check.sequence!=seq)return PollResult.SKIP;
                int id=postId(binding,seq),old=p.getInt(POSTED_ID,0);post(c,channel,id,title,text);
                if(!addCursors(p.edit(),binding,check.next).putInt(POSTED_ID,id).putLong(POSTED_SEQ,seq).commit())return PollResult.RETRY;
                if(old!=0&&old!=id)manager(c).cancel(old);
            }
            return PollResult.OK;
        }catch(Channel.AccessRejected denied){
            if(!current(c,target,guard))return PollResult.SKIP;
            // A preview can become stale between two authorized reads; it is not a revoked device.
            if(cursorAuthorized)return PollResult.RETRY;
            accessRejected=true;return PollResult.REJECTED;
        }catch(Exception offline){return PollResult.RETRY;}finally{polling.set(false);}
    }
    private Notification serviceNotification(){
        PendingIntent stop=PendingIntent.getService(this,SERVICE_ID,new Intent(this,LocalNoticeService.class).setAction(STOP),PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this,LINK_CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(MobileLocale.text("PHOENIX · Conexión privada"))
            .setContentText(MobileLocale.text("Avisos directos por tu vínculo privado")).setVisibility(Notification.VISIBILITY_SECRET).setOngoing(true)
            .setOnlyAlertOnce(true).setContentIntent(open(this)).addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel,MobileLocale.text("Detener"),stop).build()).build();
    }
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        EmbeddedTailnet.initialize(this);
        if(intent!=null&&STOP.equals(intent.getAction())){cancel(this);return START_NOT_STICKY;}
        if(!enabled(prefs(this))||!prefs(this).contains("target")){stopSelf();return START_NOT_STICKY;}
        channels(this);if(!available(this,LINK_CHANNEL)){stopSelf();return START_NOT_STICKY;}
        try{if(Build.VERSION.SDK_INT>=34)startForeground(SERVICE_ID,serviceNotification(),ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
            else startForeground(SERVICE_ID,serviceNotification());}
        catch(RuntimeException unsupported){stopSelf();return START_NOT_STICKY;}
        if(!alive){alive=true;timer=Executors.newSingleThreadScheduledExecutor();schedule(0);}
        ensureScheduled(this);return START_STICKY;
    }
    private void schedule(int seconds){
        if(!alive||timer==null||timer.isShutdown())return;
        try{timer.schedule(()->{
            if(!alive)return;
            if(!enabled(prefs(this))||!prefs(this).contains("target")||!available(this,LINK_CHANNEL)||
                (!available(this,REPLY_CHANNEL)&&!available(this,NOTICE_CHANNEL))){stopSelf();return;}
            PollResult result=pollOnce(this,()->alive);
            LocalNoticePolicy.Retry retry=LocalNoticePolicy.retry(retrySeconds,consecutiveRejections,
                result==PollResult.RETRY||result==PollResult.REJECTED,result==PollResult.REJECTED);
            retrySeconds=retry.seconds;consecutiveRejections=retry.rejections;
            if(retry.paused){stopSelf();return;}
            schedule(Math.max(retrySeconds,PhoneTools.conserve(this)?30:5));
        },seconds,TimeUnit.SECONDS);}catch(RejectedExecutionException stopped){}
    }
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public void onDestroy(){alive=false;if(timer!=null)timer.shutdownNow();stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy();}
}
