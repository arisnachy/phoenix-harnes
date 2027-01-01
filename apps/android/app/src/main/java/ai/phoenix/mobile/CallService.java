package ai.phoenix.mobile;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.os.*;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.SSLException;
import org.json.*;

/** A user-initiated call owns audio and authenticated transport, not an Activity. */
public final class CallService extends Service {
    static final String START="ai.phoenix.mobile.CALL_START", END="ai.phoenix.mobile.CALL_END", MUTE="ai.phoenix.mobile.CALL_MUTE";
    private static final int NOTIFICATION=327, POLL_IDLE=2500;
    private static final String NOTIFICATION_CHANNEL="phoenix_live_call";
    interface Observer { void changed(Snapshot snapshot); void sessionRead(JSONObject reply); }
    static final class Snapshot {
        final boolean connected,connecting,muted,awaitingReply;
        final long connectedAt;
        final String message,activity;
        Snapshot(boolean connected,boolean connecting,boolean muted,boolean awaitingReply,long connectedAt,String message,String activity){
            this.connected=connected;this.connecting=connecting;this.muted=muted;this.awaitingReply=awaitingReply;
            this.connectedAt=connectedAt;this.message=message;this.activity=activity;
        }
    }
    final class LocalBinder extends Binder { CallService service(){return CallService.this;} }
    private final LocalBinder binder=new LocalBinder();
    private final CallLifetime life=new CallLifetime();
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private Observer observer;
    private JSONObject lastSessionRead;
    private static volatile CallService pollOwner;
    static boolean ownsPolling(){return pollOwner!=null;}
    private SharedPreferences prefs;
    private Channel channel;
    private Channel.CallLease callLease;
    private VoiceCapture capture;
    private String captureStream,pendingInputId;
    private boolean cancellingInput;
    private CallAudioPlayer player;
    private ToneGenerator ring;
    private AudioManager audioManager;
    private PowerManager.WakeLock awake;
    private AudioFocusRequest focusRequest;
    private AudioDeviceInfo previousDevice;
    private int previousMode,spokenAfter,captureToken,playTicket,readFailures,readingGeneration=-1;
    private boolean previousSpeaker,foreground,muted,speaking,awaitingReply,replyStarted,earlyVoice,focusPaused;
    private long connectedAt,awaitingSince;
    private String message=MobileLocale.text("Llamada finalizada"),activity="idle";
    @Override public void onCreate(){super.onCreate();EmbeddedTailnet.initialize(this);prefs=getSharedPreferences("private",MODE_PRIVATE);channel=Channel.shared(prefs);}
    @Override public IBinder onBind(Intent intent){return binder;}
    void observe(Observer value){observer=value;life.attachView();publish();if(life.active()&&lastSessionRead!=null)publishRead(lastSessionRead);}
    void unobserve(Observer value){if(observer==value){observer=null;life.detachView();}}
    Snapshot snapshot(){return new Snapshot(life.active(),life.starting(),muted,awaitingReply,connectedAt,message,activity);}
    private void publish(){
        if(observer!=null&&life.hasView())try{observer.changed(snapshot());}catch(RuntimeException ignored){android.util.Log.w("PhoenixVoice","Call view detached unexpectedly");}
    }
    private void publishRead(JSONObject result){
        if(observer!=null&&life.hasView())try{observer.sessionRead(result);}catch(RuntimeException ignored){android.util.Log.w("PhoenixVoice","Chat view could not render a call snapshot");}
    }
    private void state(String text,String phase){message=MobileLocale.text(text);activity=phase;publish();}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        String action=intent==null?null:intent.getAction();
        if(START.equals(action))begin();
        else if(END.equals(action))end(MobileLocale.text("Llamada finalizada"));
        else if(MUTE.equals(action)&&life.active())toggleMute();
        else if(!life.running())stopSelf();
        return START_NOT_STICKY;
    }
    private PendingIntent command(String action,int request){return PendingIntent.getService(this,request,new Intent(this,CallService.class).setAction(action),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);}
    private Notification notification(){
        NotificationManager nm=getSystemService(NotificationManager.class);
        NotificationChannel nc=new NotificationChannel(NOTIFICATION_CHANNEL,MobileLocale.text("Llamadas de Finix"),NotificationManager.IMPORTANCE_LOW);
        nc.setShowBadge(false);nm.createNotificationChannel(nc);
        Intent open=new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent content=PendingIntent.getActivity(this,327,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this,NOTIFICATION_CHANNEL).setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(MobileLocale.text("Finix · llamada privada")).setContentText(muted?MobileLocale.text("Micrófono silenciado"):MobileLocale.text("Llamada en curso · toca para volver"))
            .setCategory(Notification.CATEGORY_CALL).setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setOngoing(true)
            .setContentIntent(content).addAction(new Notification.Action.Builder(null,muted?MobileLocale.text("Activar micrófono"):MobileLocale.text("Silenciar"),command(MUTE,328)).build())
            .addAction(new Notification.Action.Builder(null,MobileLocale.text("Colgar"),command(END,329)).build()).build();
    }
    private void notificationRefresh(){if(foreground)try{getSystemService(NotificationManager.class).notify(NOTIFICATION,notification());}catch(RuntimeException ignored){}}
    private void begin(){
        if(life.running())return;
        if(!prefs.contains("target")||checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED){stopSelf();return;}
        final Channel.CallLease lease;
        try{lease=channel.newCall();}catch(RuntimeException e){stopSelf();return;}
        callLease=lease;pollOwner=this;lastSessionRead=null;captureStream=null;pendingInputId=null;cancellingInput=false;
        int token=life.begin();muted=false;speaking=false;focusPaused=false;readFailures=0;readingGeneration=-1;
        try{
            Notification n=notification();
            if(Build.VERSION.SDK_INT>=30)startForeground(NOTIFICATION,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE|ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTIFICATION,n);
            foreground=true;
            PowerManager power=getSystemService(PowerManager.class);if(power!=null){awake=power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"PHOENIX:ActiveVoiceCall");awake.setReferenceCounted(false);awake.acquire(4L*60*60*1000); }
        }catch(RuntimeException e){end(MobileLocale.text("Android no pudo mantener la llamada en segundo plano"));return;}
        state(MobileLocale.text("Llamando a Finix…"),"preparing");
        try{ring=new ToneGenerator(AudioManager.STREAM_MUSIC,45);ringLoop.run();}catch(RuntimeException ignored){}
        worker.execute(()->{
            try{JSONObject reply=lease.request("voice.start",null);ui.post(()->{
                if(!life.connected(token))return;
                stopRing();earlyVoice=reply.optBoolean("earlyVoice");spokenAfter=reply.optInt("after",0);
                awaitingReply=false;replyStarted=false;connectedAt=SystemClock.elapsedRealtime();
                if(!routeAudio()){end(MobileLocale.text("No se pudo activar el audio de la llamada"));return;}
                state(MobileLocale.text("Preparando el micrófono…"),"idle");startCapture();schedulePoll(0);
            });}catch(Exception e){ui.post(()->{if(life.current(token))end(MobileLocale.text("No se pudo iniciar la llamada local. Comprueba la conexión."));});}
        });
    }
    private final Runnable ringLoop=new Runnable(){public void run(){if(!life.starting()||ring==null)return;ring.startTone(ToneGenerator.TONE_SUP_RINGTONE,1100);ui.postDelayed(this,2600);}};
    private void stopRing(){ui.removeCallbacks(ringLoop);if(ring!=null){ring.stopTone();ring.release();ring=null;}}
    private boolean routeAudio(){
        try{
            audioManager=getSystemService(AudioManager.class);if(audioManager==null)return false;
            previousMode=audioManager.getMode();previousSpeaker=audioManager.isSpeakerphoneOn();
            if(Build.VERSION.SDK_INT>=31)previousDevice=audioManager.getCommunicationDevice();
            focusRequest=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()).setOnAudioFocusChangeListener(this::focus,ui).build();
            if(audioManager.requestAudioFocus(focusRequest)!=AudioManager.AUDIOFOCUS_REQUEST_GRANTED)return false;
            audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
            if(Build.VERSION.SDK_INT>=31){for(AudioDeviceInfo d:audioManager.getAvailableCommunicationDevices())if(d.getType()==AudioDeviceInfo.TYPE_BUILTIN_SPEAKER){audioManager.setCommunicationDevice(d);break;}}
            else audioManager.setSpeakerphoneOn(true);
            return true;
        }catch(RuntimeException e){return false;}
    }
    private void focus(int change){
        if(!life.active())return;
        if(change==AudioManager.AUDIOFOCUS_LOSS){end(MobileLocale.text("Llamada finalizada: el sistema necesita el audio"));return;}
        if(change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT||change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK){
            focusPaused=true;if(capture!=null)capture.cancel();cancelPlayback();state(MobileLocale.text("Audio pausado por otra aplicación"),"idle");
        }else if(change==AudioManager.AUDIOFOCUS_GAIN&&focusPaused){focusPaused=false;state(muted?MobileLocale.text("Micrófono silenciado"):MobileLocale.text("Te escucho"),"idle");startCapture();schedulePoll(0);}
    }
    private void restoreAudio(){
        if(audioManager==null)return;
        try{if(focusRequest!=null)audioManager.abandonAudioFocusRequest(focusRequest);if(Build.VERSION.SDK_INT>=31){audioManager.clearCommunicationDevice();if(previousDevice!=null)audioManager.setCommunicationDevice(previousDevice);}else audioManager.setSpeakerphoneOn(previousSpeaker);audioManager.setMode(previousMode);}catch(RuntimeException ignored){}
        audioManager=null;previousDevice=null;focusRequest=null;
    }
    AudioManager audioManager(){return audioManager;}
    private void cancelCapture(){if(capture!=null){captureToken++;capture.cancelWithoutHost();capture=null;}speaking=false;}
    private void cancelPlayback(){if(player!=null){playTicket++;player.cancelWithoutHost();player=null;}}
    void end(String reason){
        boolean running=life.running();life.end();awaitingReply=false;replyStarted=false;earlyVoice=false;focusPaused=false;connectedAt=0;muted=false;
        final Channel.CallLease endingLease=callLease;callLease=null;readingGeneration=-1;captureStream=null;pendingInputId=null;cancellingInput=false;
        if(endingLease!=null)endingLease.close();if(pollOwner==this)pollOwner=null;lastSessionRead=null;
        ui.removeCallbacks(poll);stopRing();cancelCapture();cancelPlayback();restoreAudio();
        if(awake!=null){if(awake.isHeld())awake.release();awake=null;}
        // One serialized end follows even a pending start. A stale start cannot rekindle the call.
        if(running&&endingLease!=null)worker.execute(()->{try{endingLease.end();}catch(Exception ignored){}});
        if(foreground){stopForeground(STOP_FOREGROUND_REMOVE);foreground=false;}
        state(reason,"idle");stopSelf();
    }
    void toggleMute(){if(!life.active())return;muted=!muted;if(muted){if(capture!=null)capture.cancel();state(MobileLocale.text("Micrófono silenciado"),"idle");}else{state(MobileLocale.text("Te escucho"),"idle");startCapture();}notificationRefresh();}
    void interrupt(){
        if(!life.active())return;
        awaitingReply=false;replyStarted=false;
        if(pendingInputId!=null&&!cancellingInput&&callLease!=null){
            cancellingInput=true;final int token=life.token();final Channel.CallLease lease=callLease;
            state(MobileLocale.text("Interrumpiendo la voz."),"idle");
            worker.execute(()->{
                boolean cancelled=false;try{lease.request("voice.cancel",null);cancelled=true;}catch(Exception ignored){}
                final boolean ok=cancelled;
                ui.post(()->{if(!life.current(token))return;cancellingInput=false;
                    if(ok){pendingInputId=null;state(muted?MobileLocale.text("Micr\u00f3fono silenciado"):MobileLocale.text("Te escucho"),"idle");startCapture();}
                    else{state(MobileLocale.text("No se pudo interrumpir a tiempo; comprobando la conexi\u00f3n."),"thinking");}
                    schedulePoll(0);
                });
            });
        }else if(player!=null){player.cancel();}else startCapture();
        publish();
    }
    void duplexChanged(boolean enabled){if(!life.active()||player==null)return;if(enabled&&!muted)startCapture();else if(!enabled&&!speaking)cancelCapture();}
    void expectReply(){if(!life.active())return;awaitingReply=true;replyStarted=false;awaitingSince=SystemClock.elapsedRealtime();state(MobileLocale.text("Finix está procesando tu mensaje…"),"thinking");schedulePoll(0);}
    private void startCapture(){
        if(!life.active()||callLease==null||muted||focusPaused||pendingInputId!=null||cancellingInput||capture!=null||(player!=null&&!prefs.getBoolean("duplex",false)))return;
        if(checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED){end(MobileLocale.text("Permiso de micrófono revocado"));return;}
        int token=life.token(),id=++captureToken;
        capture=new VoiceCapture(callLease,result->ui.post(()->{
            if(id!=captureToken||!life.current(token))return;capture=null;speaking=false;
            if("Voz en proceso".equals(result)){
                pendingInputId=captureStream;awaitingSince=SystemClock.elapsedRealtime();state(MobileLocale.text("Interpretando tu voz."),"thinking");schedulePoll(0);
            }else if("Voz enviada".equals(result)){expectReply();if(!muted)startCapture();}
            else if(!muted){state(result,"idle");if(player==null&&("No se detectó voz".equals(result)||"Micrófono pausado".equals(result)))ui.postDelayed(()->{if(life.current(token))startCapture();},250);}
        }),false,player!=null,()->ui.post(()->{if(id==captureToken&&life.current(token)&&!muted&&capture!=null&&!speaking)state(player==null?MobileLocale.text("Te escucho"):MobileLocale.text("Puedes interrumpirme con tu voz"),"idle");}),()->ui.post(()->{
            if(id!=captureToken||!life.current(token))return;speaking=true;
            if(player!=null){awaitingReply=false;replyStarted=false;cancelPlayback();}
            state(MobileLocale.text("Escuchando tu voz"),"idle");
        }));captureStream=capture.streamId();capture.start();
    }
    void requestRefresh(){if(life.active())schedulePoll(0);}
    private final Runnable poll=this::read;
    private void schedulePoll(long delay){ui.removeCallbacks(poll);if(life.active())ui.postDelayed(poll,delay);}
    private JSONObject readVisibleCall(Channel.CallLease lease)throws Exception{
        if(LocalNoticeService.enabled(prefs)){
            try{return lease.request(new JSONObject().put("kind","session.read").put("includeNotificationCursor",true));}
            catch(Channel.AccessRejected oldHost){}
        }
        return lease.request("session.read",null);
    }
    private void read(){
        if(!life.active()||callLease==null)return;
        int token=life.token();if(readingGeneration==token)return;readingGeneration=token;
        final Channel.CallLease lease=callLease;
        if(awake!=null&&!awake.isHeld())awake.acquire(4L*60*60*1000);
        worker.execute(()->{
            try{JSONObject result=readVisibleCall(lease);ui.post(()->{
                if(readingGeneration==token)readingGeneration=-1;if(!life.current(token))return;readFailures=0;
                if(result.optBoolean("deleted")||!result.optBoolean("callAvailable")){end(MobileLocale.text("La conversación o el acceso cambiaron; llamada finalizada"));return;}
                spokenAfter=Math.max(spokenAfter,result.optInt("voiceAfter",spokenAfter));
                JSONObject input=result.optJSONObject("voiceInput");
                if(pendingInputId!=null&&!cancellingInput&&input!=null&&pendingInputId.equals(input.optString("id"))){
                    String outcome=input.optString("status");
                    if(outcome.equals("queued")){pendingInputId=null;expectReply();startCapture();}
                    else if(outcome.equals("silent")||outcome.equals("failed")||outcome.equals("cancelled")){
                        pendingInputId=null;state(outcome.equals("failed")?MobileLocale.text("No se pudo interpretar el audio."):MobileLocale.text("Te escucho"),"idle");startCapture();
                    }
                }
                String status=result.optString("status");JSONArray rows=result.optJSONArray("messages");
                lastSessionRead=result;
                publishRead(result);
                if(ReplyWatch.enabled(prefs)&&ReplyWatch.hasReply(result,prefs.getLong("watchAfter",Long.MAX_VALUE)))ReplyWatch.cancel(this);
                if(rows!=null&&awaitingReply&&!speaking&&player==null&&!focusPaused&&(earlyVoice||"idle".equals(status)))playReply(rows,status);
                schedulePoll(awaitingReply||pendingInputId!=null?350:"running".equals(status)?750:POLL_IDLE);
            });}catch(Exception e){ui.post(()->{if(readingGeneration==token)readingGeneration=-1;if(!life.current(token))return;
                if(e instanceof IOException&&!(e instanceof SSLException)&&!(e instanceof Channel.AccessRejected)&&++readFailures<=3){state(MobileLocale.text("Recuperando la conexión…"),"thinking");schedulePoll(1200);}
                else end(MobileLocale.text("Se perdió el acceso privado; llamada finalizada"));
            });}
        });
    }
    private void playReply(JSONArray rows,String status){
        for(int i=0;i<rows.length();i++){
            JSONObject row=rows.optJSONObject(earlyVoice?i:rows.length()-1-i);if(row==null)continue;
            boolean assistant="assistant".equals(row.optString("role")),visual="delivery".equals(row.optString("role"))&&row.optBoolean("voiceEligible");
            if(!assistant&&!visual)continue;int seq=row.optInt("seq");if(seq<=spokenAfter){if(!earlyVoice)break;continue;}
            if(assistant&&row.optString("text").trim().isEmpty())continue;
            if(!earlyVoice)awaitingReply=false;
            int token=life.token(),ticket=++playTicket;cancelCapture();
            player=new CallAudioPlayer(callLease,()->ui.post(()->{if(ticket==playTicket&&life.current(token)&&player!=null)state(MobileLocale.text("Finix está hablando"),"idle");}),result->ui.post(()->{
                if(ticket!=playTicket||!life.current(token))return;player=null;if(capture!=null&&!speaking)cancelCapture();
                if("Llamada conectada".equals(result)){spokenAfter=Math.max(spokenAfter,seq);replyStarted=true;}
                else{awaitingReply=false;replyStarted=false;state(result,"idle");if(!muted)startCapture();return;}
                state(muted?MobileLocale.text("Micrófono silenciado"):MobileLocale.text("Te escucho"),"idle");if(!muted)startCapture();schedulePoll(0);
            }));state(MobileLocale.text("Preparando la voz…"),"thinking");player.start(seq);if(!muted&&prefs.getBoolean("duplex",false))startCapture();return;
        }
        if("idle".equals(status)&&!replyStarted&&SystemClock.elapsedRealtime()-awaitingSince>90000){awaitingReply=false;state(MobileLocale.text("Sin respuesta de voz · revisa el chat"),"idle");startCapture();}
        if(earlyVoice&&"idle".equals(status)&&replyStarted){awaitingReply=false;replyStarted=false;if(!muted){state(MobileLocale.text("Te escucho"),"idle");startCapture();}}
    }
    @Override public void onDestroy(){if(life.running())end(MobileLocale.text("Llamada finalizada"));if(pollOwner==this)pollOwner=null;observer=null;lastSessionRead=null;life.detachView();ui.removeCallbacksAndMessages(null);worker.shutdown();super.onDestroy();}
}