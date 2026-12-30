package ai.phoenix.mobile;

import android.app.*;
import android.os.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.view.*;
import android.widget.*;
import android.content.SharedPreferences;
import java.util.concurrent.*;
import org.json.*;

public final class MainActivity extends Activity {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs,updatePrefs;
    private AndroidUpdater updater;private AndroidUpdater.Release pendingUpdate,pendingInstall;
    private int announcedVersion;private long lastUpdateCheck;private boolean updateDialogOpen;
    private Channel channel;
    private LinearLayout root, feed;
    private ScrollView scroll;
    private TextView status;
    private EditText field;
    private Button submit, stop;
    private MobileIconButton voice, call;
    private VoiceCapture capture;
    private CameraQrDialog qrCamera;
    private FinixView finix;
    private LinearLayout progressCard,chatTimeline;
    private TextView progressTitle, progressBody;
    private boolean progressExpanded;
    private TypingDots progressIndicator;
    private Button latest;
    private boolean followTail=true,renderingFeed=false,screenCaptureAllowed=false;
    private Dialog callScreen;
    private FinixView callAvatar;
    private TextView callStatus;
    private MobileIconButton callMic;
    private android.media.ToneGenerator ringTone;
    private boolean callConnecting,requestingMic,callPermissionPending,notePermissionPending,callMuted,callSpeaking;
    private int callCycle,captureToken,playbackTicket;
    private LocalVoice localVoice;
    private boolean voiceInstalling,autoAttempted;
    private LinearLayout callBar,callHome;
    private Chronometer elapsedCall;
    private TextView switchView,audioChoice;
    private boolean chatView;
    private int readFailures;
    private long lastSpokenProgress;
    private String spokenActivity="";
    private void reportActivity(JSONObject progress){
        if(progress==null||localVoice==null||audioPlayer!=null||callSpeaking||!awaitingReply||!callActive)return;
        long now=SystemClock.elapsedRealtime();
        if(now-awaitingSince<6000||now-lastSpokenProgress<20000)return;
        String activity=progress.optString("activity");
        if(activity.equals(spokenActivity))return;
        String phrase;
        switch(activity){
            case "thinking":return;
            case "searching":phrase="Déjame buscar eso.";break;
            case "reading":phrase="Estoy leyendo el contenido.";break;
            case "browsing":phrase="Estoy consultando la página.";break;
            case "verifying":phrase="Déjame comprobarlo primero.";break;
            case "generating-image":phrase="Estoy generando la imagen.";break;
            case "running-tools":case "executing":return;
            default:return;
        }
        spokenActivity=activity;lastSpokenProgress=now;
        int ticket=++playbackTicket;
        if(capture!=null){capture.cancelWithoutHost();capture=null;captureToken++;}
        audioPlayer=new CallAudioPlayer(channel,()->{},status->ui.post(()->{
            if(ticket!=playbackTicket)return;
            audioPlayer=null;
            if(active&&callActive){if(!callMuted)startVoice();refresh();}
        }));
        callNotice(phrase,activity);audioPlayer.start(0,localVoice,phrase);
    }
    private void warmVoice(int round){
        new Thread(()->{
            try{
                LocalVoice voice=new LocalVoice(getApplicationContext());
                ui.post(()->{if(active&&round==callCycle&&(callActive||callConnecting)&&localVoice==null)localVoice=voice;
                    else new Thread(voice::close).start();});
            }catch(Exception|LinkageError e){ui.post(()->{if(active&&round==callCycle)notice("Usando la voz de Desktop");});}
        },"voice-warm").start();
    }
    private void downloadVoice(){
        if(voiceInstalling)return;
        voiceInstalling=true;notice("Descargando voz local · 399 MB");
        new Thread(()->{
            try{LocalVoice.install(getApplicationContext());}
            catch(Exception ignored){}
            ui.post(()->{
                voiceInstalling=false;
                if(!active||isFinishing()||isDestroyed())return;
                if(LocalVoice.installed(this)){
                    notice("Voz local instalada");
                    if(callActive&&localVoice==null&&prefs.getBoolean("localVoice",true))warmVoice(callCycle);
                }else notice("Voz de Desktop activa · Descarga pendiente");
            });
        },"voice-install").start();
    }
    private void voiceOptions(){
        if(voiceInstalling){notice("Descargando voz…");return;}
        if(LocalVoice.installed(this)){
            prefs.edit().putBoolean("localVoice",!prefs.getBoolean("localVoice",true)).apply();
            notice(prefs.getBoolean("localVoice",true)?"Supertonic en la próxima llamada":"Voz de Desktop en la próxima llamada");return;
        }
        new AlertDialog.Builder(this).setTitle("Voz local · Supertonic 3")
            .setMessage("Descargar 399 MB de Hugging Face en este teléfono. Voz F1 en español, con expresiones experimentales. Usa Wi-Fi. El audio se sintetiza aquí. Licencia OpenRAIL de Supertone.")
            .setNegativeButton("Cancelar",null).setPositiveButton("Descargar y activar",(d,w)->{
                downloadVoice();
            }).show();
    }
    private android.media.AudioManager audioManager;private int previousAudioMode;private boolean previousSpeaker;
    private android.media.AudioDeviceInfo previousDevice;
    private long visibleSeq;
    private boolean photoAvailable;
    private boolean voiceAvailable,mediaAvailable,callAvailable,callActive,awaitingReply;
    private int spokenAfter;
    private boolean earlyVoice,replyStarted;
    private long awaitingSince;
    private CallAudioPlayer audioPlayer;
    private String last = "";
    private final java.util.ArrayList<String> renderedRows=new java.util.ArrayList<>();
    private final java.util.ArrayList<Integer> rowEnds=new java.util.ArrayList<>();
    private volatile boolean active, authorized;
    private boolean reading, sending;
    private volatile int epoch;
    private static final int INK = 0xff271f20, FIRE = 0xffb33d1b, GRAY = 0xff675e5a, PAPER = 0xfffffaf6;

    private int dp(int n) { return Math.round(n*getResources().getDisplayMetrics().density); }
    private GradientDrawable panel(int color,int radius) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(radius));
        return bg;
    }
    private TextView label(String s,int size,int color,boolean bold) {
        TextView v = new TextView(this);
        v.setText(s); v.setTextSize(size); v.setTextColor(color);
        if (bold) v.setTypeface(Typeface.DEFAULT_BOLD);
        v.setPadding(0,dp(6),0,dp(6));
        return v;
    }
    private Button button(String s,boolean primary) {
        Button v = new Button(this);
        v.setText(s); v.setAllCaps(false); v.setTextSize(15);
        v.setTextColor(primary ? Color.WHITE : FIRE);
        v.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
        v.setBackground(new android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(0x22271912),panel(primary?FIRE:0xffffe9da,24),null));
        v.setPadding(dp(14),0,dp(14),0);
        v.setMinHeight(dp(48)); v.setStateListAnimator(null);
        return v;
    }
    private void notice(String s) { status.setText(s); }
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setStatusBarColor(PAPER);
        getWindow().setNavigationBarColor(PAPER);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        prefs = getSharedPreferences("private",MODE_PRIVATE);
        channel = Channel.shared(prefs);
        updatePrefs=getSharedPreferences("updates",MODE_PRIVATE);updater=new AndroidUpdater(this);
        show();
    }
    private void show() {
        if(finix!=null){finix.destroy();finix=null;}
        if(capture!=null)capture.cancel();
        progressCard=null;progressExpanded=false;voiceAvailable=false;voice=null;call=null;
        epoch++;
        last = "";renderedRows.clear();rowEnds.clear();followTail=true;renderingFeed=false;latest=null;progressIndicator=null;
        channel.chatReady();
        boolean linked = prefs.contains("target");if(!linked){screenCaptureAllowed=false;getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);}
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(PAPER);
        root.setOnApplyWindowInsetsListener((v,i) -> {
            v.setPadding(dp(16),dp(8)+i.getSystemWindowInsetTop(),dp(16),dp(8)+i.getSystemWindowInsetBottom());
            return i;
        });
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL); header.setGravity(Gravity.CENTER_VERTICAL);
        if(linked) {
            finix=new FinixView(this);
            LinearLayout.LayoutParams avatarParams=new LinearLayout.LayoutParams(dp(58),dp(54));
            avatarParams.setMargins(0,0,dp(8),0);header.addView(finix,avatarParams);
        }
        LinearLayout title = new LinearLayout(this); title.setOrientation(LinearLayout.VERTICAL);
        TextView brand = label(linked ? "Finix" : "PHOENIX",linked?20:17,linked?INK:FIRE,true);
        brand.setLetterSpacing(linked?-0.015f:0.135f);
        brand.setPadding(0,0,0,0);
        title.addView(brand);
        status = label(linked ? "Conectando con tu PC…" : "Conexión privada",12,GRAY,false);
        status.setPadding(0,dp(2),0,dp(3));
        title.addView(status);
        header.addView(title,new LinearLayout.LayoutParams(0,-2,1));
        Button options = button("···",false);
        options.setContentDescription("Opciones de conexión");
        options.setTextSize(22); options.setMinWidth(dp(46)); options.setPadding(dp(10),0,dp(10),0);
        if (linked) {
            call=new MobileIconButton(this,MobileIconButton.Glyph.CALL,FIRE);
            call.setBackground(panel(0xfff4e8df,24));
            call.setContentDescription("Iniciar llamada de voz");
            call.setVisibility(View.VISIBLE); call.setEnabled(false); call.setOnClickListener(v->toggleCall());
            LinearLayout.LayoutParams callParams=new LinearLayout.LayoutParams(dp(48),dp(48));
            callParams.setMargins(0,0,dp(8),0); header.addView(call,callParams);
            header.addView(options,new LinearLayout.LayoutParams(dp(48),dp(48)));
        }
        root.addView(header);
        View divider=new View(this); divider.setBackgroundColor(0xffe3ddd4);
        LinearLayout.LayoutParams dividerParams=new LinearLayout.LayoutParams(-1,dp(1));
        dividerParams.setMargins(0,dp(8),0,dp(8)); root.addView(divider,dividerParams);
        if(linked){
            progressCard=new LinearLayout(this);progressCard.setOrientation(LinearLayout.VERTICAL);
            progressCard.setPadding(dp(12),dp(8),dp(12),dp(8));
            GradientDrawable progressBg=panel(Color.WHITE,14);progressBg.setStroke(dp(1),0xffded7cd);
            progressCard.setBackground(progressBg);progressCard.setVisibility(View.GONE);
            progressTitle=label("",12,FIRE,true);progressTitle.setPadding(0,0,0,dp(4));
            progressBody=label("",13,GRAY,false);progressBody.setPadding(0,0,0,0);
            progressBody.setMaxLines(2);progressBody.setEllipsize(android.text.TextUtils.TruncateAt.END);
            LinearLayout statusRow=new LinearLayout(this);statusRow.setGravity(Gravity.CENTER_VERTICAL);
            progressIndicator=new TypingDots(this,FIRE);
            statusRow.addView(progressIndicator,new LinearLayout.LayoutParams(dp(50),dp(22)));
            LinearLayout.LayoutParams titleParams=new LinearLayout.LayoutParams(0,-2,1);titleParams.setMargins(dp(8),0,0,0);statusRow.addView(progressTitle,titleParams);
            progressCard.addView(statusRow);progressCard.addView(progressBody);
            progressCard.setOnClickListener(v->{progressExpanded=!progressExpanded;progressBody.setMaxLines(progressExpanded?12:2);});

        }
        field = new EditText(this);
        field.setTextSize(16); field.setTextColor(INK); field.setHintTextColor(GRAY);
        field.setBackground(panel(Color.WHITE,18));
        field.setPadding(dp(16),dp(15),dp(16),dp(15));
        field.setMaxLines(4);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        field.setSaveEnabled(false);
        field.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        submit = button(linked ? "Enviar" : "Revisar invitación",true);
        if (!linked) {
            scroll = new ScrollView(this);
            LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL);
            box.setPadding(dp(3),dp(12),dp(3),dp(24));
            FrameLayout hero=new FrameLayout(this);
            GradientDrawable glow=new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xffffebd8,0xffffd0ae,0xfffff6e8});
            glow.setCornerRadius(dp(30));hero.setBackground(glow);hero.setClipToOutline(true);
            hero.addView(new WelcomeOrbit(this),new FrameLayout.LayoutParams(-1,-1));
            finix=new FinixView(this);
            hero.addView(finix,new FrameLayout.LayoutParams(dp(144),dp(144),Gravity.CENTER));
            box.addView(hero,new LinearLayout.LayoutParams(-1,dp(172)));
            TextView headline=label("Tu PC, en tu bolsillo",30,INK,true);
            headline.setLetterSpacing(-0.035f);headline.setPadding(0,dp(22),0,dp(2));box.addView(headline);
            TextView intro=label("Abre Conectar móvil en PHOENIX Desktop. Escanea el QR de vinculación y compara la huella en ambos dispositivos.",15,GRAY,false);
            intro.setLineSpacing(dp(3),1);intro.setPadding(0,dp(6),0,dp(18));box.addView(intro);
            field.setHint("Invitación privada");
            field.setInputType(0x81);
            Button liveQr = button("Escanear QR",true);
            liveQr.setOnClickListener(v -> scanQrCamera());box.addView(liveQr);
            Button qr = button("Elegir QR de la galería",false);
            qr.setOnClickListener(v -> startActivityForResult(new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT)
                .setType("image/*").addCategory(android.content.Intent.CATEGORY_OPENABLE).putExtra(android.content.Intent.EXTRA_LOCAL_ONLY,true),17));
            LinearLayout.LayoutParams qrParams=new LinearLayout.LayoutParams(-1,-2);
            qrParams.topMargin=dp(10);box.addView(qr,qrParams);
            Button toggle=button("Usar código manual  ＋",false);toggle.setBackgroundColor(Color.TRANSPARENT);
            box.addView(toggle);
            LinearLayout manual=new LinearLayout(this);manual.setOrientation(LinearLayout.VERTICAL);
            manual.setVisibility(View.GONE);box.addView(manual);
            manual.addView(field);
            manual.addView(label("La invitación caduca en 60 segundos.",13,GRAY,false));
            manual.addView(submit);
            toggle.setOnClickListener(v->{
                boolean expand=manual.getVisibility()!=View.VISIBLE;
                manual.setVisibility(expand?View.VISIBLE:View.GONE);
                toggle.setText(expand?"Ocultar código manual  −":"Usar código manual  ＋");
                if(expand)scroll.post(()->scroll.fullScroll(View.FOCUS_DOWN));
            });
            Button release=button("Actualizaciones",false);release.setBackgroundColor(Color.TRANSPARENT);
            release.setOnClickListener(v->updateSettings());box.addView(release);
            TextView credits = label("Lector QR · ZXing · Licencia Apache 2.0",12,GRAY,false);
            credits.setGravity(Gravity.CENTER);credits.setOnClickListener(v -> {
                try (java.io.InputStream in = getAssets().open("ZXing.txt");
                     java.util.Scanner sc = new java.util.Scanner(in,"UTF-8")) {
                    sc.useDelimiter("\\A");
                    new AlertDialog.Builder(this).setTitle("ZXing").setMessage(sc.next()).setPositiveButton("Cerrar",null).show();
                } catch (Exception e) { notice("No pude abrir la licencia."); }
            });
            box.addView(credits);
            scroll.addView(box); root.addView(scroll);
            submit.setOnClickListener(v -> review());
        } else {
            LinearLayout actions = new LinearLayout(this);
            stop = button("Detener tarea",false); Button forget = button("Desvincular",false);
            actions.setGravity(Gravity.END);
            actions.addView(stop); root.addView(actions);
            stop.setVisibility(View.GONE);
            options.setOnClickListener(v -> {
                PopupMenu menu=new PopupMenu(this,options);
                menu.getMenu().add(screenCaptureAllowed?"Proteger capturas":"Permitir capturas").setOnMenuItemClickListener(item->{toggleScreenCapture();return true;});
                menu.getMenu().add(LocalVoice.installed(this)?"Supertonic 3 · español":"Descargar voz expresiva · 399 MB")
                    .setCheckable(LocalVoice.installed(this)).setChecked(prefs.getBoolean("localVoice",true))
                    .setOnMenuItemClickListener(item->{voiceOptions();return true;});
                menu.getMenu().add("Interrumpir con voz · experimental").setCheckable(true)
                    .setChecked(prefs.getBoolean("duplex",false)).setOnMenuItemClickListener(item->{
                        if(!item.isChecked())new AlertDialog.Builder(this).setTitle("Interrumpir con voz")
                            .setMessage("Durante una llamada visible el micrófono podrá seguir escuchando mientras habla Finix. Requiere filtros de eco y ruido. Si el teléfono no los admite, usa el botón para interrumpir.")
                            .setNegativeButton("Cancelar",null).setPositiveButton("Activar",(d,w)->prefs.edit().putBoolean("duplex",true).apply()).show();
                        else prefs.edit().putBoolean("duplex",false).apply();
                        return true;
                    });
                menu.getMenu().add("Equipo · Dot de ChatGPT").setOnMenuItemClickListener(item->{
                    if(callActive||callConnecting||capture!=null)notice("Termina la llamada o la nota antes de abrir Dot.");
                    else DotPanel.show(this,prefs,field);
                    return true;
                });
                menu.getMenu().add(ReplyWatch.enabled(prefs)?"Cancelar aviso de respuesta":"Avisarme de la próxima respuesta").setOnMenuItemClickListener(item->{
                    if(ReplyWatch.enabled(prefs)){ReplyWatch.cancel(this);notice("Aviso desactivado");return true;}
                    if(!authorized){notice("Conecta con Desktop antes de activar avisos.");return true;}
                    new AlertDialog.Builder(this).setTitle("Aviso privado de Finix")
                        .setMessage("Durante las próximas 12 horas se comprobará periódicamente este chat en segundo plano. Recibirás un solo aviso sin contenido. Android puede retrasarlo.")
                        .setNegativeButton("Cancelar",null).setPositiveButton("Activar",(d,w)->{
                            if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED)
                                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},75);
                            else armWatch();
                        }).show();return true;
                });
                menu.getMenu().add("Acciones del teléfono").setOnMenuItemClickListener(item->{phoneActions();return true;});
                menu.getMenu().add("Actualizaciones").setOnMenuItemClickListener(item->{updateSettings();return true;});
                menu.getMenu().add("Desvincular dispositivo").setOnMenuItemClickListener(item -> { forget.performClick(); return true; });
                menu.show();
            });
            scroll = new ScrollView(this);
            feed = new LinearLayout(this); feed.setOrientation(LinearLayout.VERTICAL);
            chatTimeline=new LinearLayout(this);chatTimeline.setOrientation(LinearLayout.VERTICAL);chatTimeline.addView(feed,new LinearLayout.LayoutParams(-1,-2));
            LinearLayout.LayoutParams pp=new LinearLayout.LayoutParams(-2,-2);pp.setMargins(0,dp(8),0,dp(8));
            scroll.addView(chatTimeline); root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));root.addView(progressCard,pp);
            latest=button("↓ Ir al último mensaje",false);latest.setVisibility(View.GONE);latest.setOnClickListener(v->{followTail=true;moveToTail();});root.addView(latest);
            scroll.setOnScrollChangeListener((v,x,y,ox,oy)->{if(renderingFeed)return;followTail=chatTimeline.getHeight()-scroll.getHeight()-y<=dp(36);latest.setVisibility(followTail?View.GONE:View.VISIBLE);});
            field.setHint("Escribe a PHOENIX…");
            access(false, false);
            LinearLayout composer=new LinearLayout(this);
            composer.setGravity(Gravity.BOTTOM);
            composer.setPadding(dp(8),dp(6),dp(6),dp(6));
            GradientDrawable shell=panel(Color.WHITE,30); shell.setStroke(dp(1),0xffded7cd);
            composer.setBackground(shell);composer.setElevation(dp(3));
            field.setPadding(dp(10),dp(10),dp(5),dp(10));
            Button add=button("＋",false);add.setContentDescription("Agregar al chat");
            add.setPadding(0,0,0,0);add.setTextSize(23);add.setBackgroundColor(Color.TRANSPARENT);
            add.setOnClickListener(v->composerMenu(add));composer.addView(add,new LinearLayout.LayoutParams(dp(44),dp(48)));
            composer.addView(field,new LinearLayout.LayoutParams(0,-2,1));
            voice=new MobileIconButton(this,MobileIconButton.Glyph.MICROPHONE,FIRE); voice.setBackground(panel(0xfff4e8df,24)); voice.setContentDescription("Grabar nota de voz");
            voice.setVisibility(View.VISIBLE); voice.setEnabled(false); voice.setOnClickListener(v -> toggleVoice());
            composer.addView(voice,new LinearLayout.LayoutParams(dp(48),dp(48)));
            submit=new MobileIconButton(this,MobileIconButton.Glyph.SEND,Color.WHITE);
            submit.setBackground(panel(FIRE,24)); submit.setContentDescription("Enviar mensaje");
            submit.setEnabled(false);
            submit.setPadding(0,0,0,0); submit.setMinWidth(dp(44));
            LinearLayout.LayoutParams sendParams=new LinearLayout.LayoutParams(dp(48),dp(48)); sendParams.setMargins(dp(5),0,0,0);
            composer.addView(submit,sendParams);
            LinearLayout.LayoutParams composerParams=new LinearLayout.LayoutParams(-1,-2); composerParams.setMargins(0,dp(9),0,dp(2));
            root.addView(composer,composerParams);
            stop.setOnClickListener(v -> action("session.stop",null));
            submit.setOnClickListener(v -> {
                String text = field.getText().toString().trim();
                if (!text.isEmpty()) action("chat.send",text);
            });
            forget.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle("¿Eliminar la clave de este teléfono?")
                .setMessage("Revoca también el dispositivo en Desktop.").setNegativeButton("Cancelar",null)
                .setPositiveButton("Desvincular",(dialog,i) -> {
                    ReplyWatch.cancel(this);
                    endCall();if(capture!=null)capture.cancel();
                    epoch++;
                    worker.execute(() -> {
                        try { channel.forget(); ui.post(this::show); }
                        catch (Exception e) { ui.post(() -> notice("No se pudo borrar la clave.")); }
                    });
                }).show());
        }
        setContentView(root);
        if (active) refresh();
    }
    @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
        super.onActivityResult(request,result,data);
        if(request==PhoneTools.PHOTO||request==PhoneTools.DOCUMENT){
            if(result!=RESULT_OK||data==null||data.getData()==null||!prefs.contains("target"))return;
            android.net.Uri selected=data.getData();
            if(!"content".equals(selected.getScheme())||"ai.phoenix.mobile.update".equals(selected.getAuthority()))return;
            if(request==PhoneTools.DOCUMENT){
                try{PhoneTools.inspect(this,selected);}catch(RuntimeException error){notice("No hay visor compatible para este archivo.");}
            }else preparePhoto(selected);
            return;
        }
        if (request != 17 || result != RESULT_OK || data == null || data.getData() == null || prefs.contains("target")) return;
        android.net.Uri uri = data.getData();
        if (!"content".equals(uri.getScheme())) return;
        int current = epoch;
        worker.execute(() -> {
            try {
                Bitmap bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(),uri),(decoder,info,source) -> {
                    int max = Math.max(info.getSize().getWidth(),info.getSize().getHeight());
                    decoder.setTargetSampleSize(Math.max(1,(max + 1599)/1600));
                    decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                });
                int w = bitmap.getWidth(), h = bitmap.getHeight();
                if (w > 1800 || h > 1800) throw new java.io.IOException();
                int[] pixels = new int[w*h];
                bitmap.getPixels(pixels,0,w,0,0,w,h);
                bitmap.recycle();
                com.google.zxing.RGBLuminanceSource source = new com.google.zxing.RGBLuminanceSource(w,h,pixels);
                String invitation = new com.google.zxing.qrcode.QRCodeReader().decode(new com.google.zxing.BinaryBitmap(
                    new com.google.zxing.common.HybridBinarizer(source))).getText();
                ui.post(() -> { if (current == epoch) { field.setText(invitation); review(); } });
            } catch (Exception e) { ui.post(() -> notice("No pude leer ese QR. Prueba con la imagen original.")); }
        });
    }
    private void scanQrCamera() {
        if(!active||prefs.contains("target"))return;
        if(checkSelfPermission(android.Manifest.permission.CAMERA)!=android.content.pm.PackageManager.PERMISSION_GRANTED){
            requestPermissions(new String[]{android.Manifest.permission.CAMERA},32);return;
        }
        if(qrCamera!=null)qrCamera.close();
        qrCamera=new CameraQrDialog(this,new CameraQrDialog.Result(){
            public void found(String value){qrCamera=null;field.setText(value);review();}
            public void error(String value){qrCamera=null;notice(value);}
        });
    }
    private void review() {
        try {
            JSONObject target = Channel.invitation(field.getText().toString().trim());
            field.setText("");
            new AlertDialog.Builder(this).setTitle("Confirma tu PC")
                .setMessage(target.getString("address")+"\n\nHuella SHA-256\n"+target.getString("pin"))
                .setNegativeButton("Cancelar",null).setPositiveButton("Vincular",(dialog,i) -> {
                    submit.setEnabled(false);
                    worker.execute(() -> {
                        try { channel.pair(target); ui.post(this::show); }
                        catch (Exception e) { ui.post(() -> { submit.setEnabled(true); notice(Channel.pairingError(e)); }); }
                    });
                }).show();
        } catch (Exception e) { notice("Revisa la invitación de Desktop."); }
    }
    private void figure(JSONObject figure) {
        JSONArray labels = figure.optJSONArray("labels"), rows = figure.optJSONArray("rows");
        if (labels == null || rows == null || rows.length() == 0) return;
        LinearLayout card = new LinearLayout(this); card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable surface=panel(Color.WHITE,16); surface.setStroke(dp(1),0xffe3ddd4);
        card.setBackground(surface); card.setPadding(dp(12),dp(9),dp(12),dp(12));
        card.addView(label(figure.optString("title"),15,INK,true));
        if(MobileChartView.supports(figure.optString("chartType")))card.addView(new MobileChartView(this,figure),new LinearLayout.LayoutParams(-1,dp(216)));
        HorizontalScrollView pane = new HorizontalScrollView(this);
        TableLayout table = new TableLayout(this);
        int[] palette = {FIRE,0xff17736b,0xff494fa1,0xff834470,0xff395773,0xff795710};
        double max = 0;
        boolean bars = figure.optBoolean("bars") && labels.length() == 2;
        for (int i=0; i<rows.length(); i++) {
            double value = rows.optJSONArray(i).optDouble(1);
            max = Math.max(max,value);
            if (value < 0) bars = false;
        }
        for (int i=-1; i<rows.length(); i++) {
            JSONArray values = i<0 ? labels : rows.optJSONArray(i);
            TableRow line = new TableRow(this);
            line.setBackgroundColor(i<0 ? 0xfff2e7dc : i%2==0 ? Color.WHITE : 0xfff4f1ec);
            for (int j=0; j<values.length(); j++) {
                TextView cell = label(values.optString(j),14,j==0 ? INK : palette[(j-1)%palette.length],i<0);
                cell.setPadding(dp(10),dp(9),dp(10),dp(9));
                cell.setMaxWidth(dp(220));
                line.addView(cell);
            }
            if (bars && !MobileChartView.supports(figure.optString("chartType")) && max>0 && i>=0) {
                FrameLayout track = new FrameLayout(this);
                track.setMinimumWidth(dp(125));
                View bar = new View(this);
                bar.setBackground(panel(FIRE,4));
                track.addView(bar,new FrameLayout.LayoutParams((int)(dp(125)*values.optDouble(1)/max),dp(11),Gravity.CENTER_VERTICAL));
                line.addView(track,new TableRow.LayoutParams(dp(125),-1));
            }
            table.addView(line);
        }
        pane.addView(table); card.addView(pane);
        for(String key:new String[]{"caption","source","note"}){
            final String value=figure.optString(key,"");
            if(!value.isEmpty())card.addView(label((key.equals("source")?"Fuente: ":key.equals("note")?"Nota: ":"")+value,12,GRAY,false));
        }
        feed.addView(card);
    }
    private void access(boolean allowed, boolean running) {
        authorized = allowed;
        submit.setEnabled(allowed && !sending);
        stop.setEnabled(allowed && running); stop.setVisibility(allowed && running ? View.VISIBLE : View.GONE);
        field.setEnabled(callActive||capture == null);
        if(voice!=null){boolean ready=allowed&&(voiceAvailable||callActive);voice.setVisibility(callActive?View.GONE:View.VISIBLE);voice.setEnabled(ready);voice.setAlpha(ready?1f:0.45f);voice.setContentDescription(ready?"Grabar nota de voz":"Nota de voz no disponible: revisa los permisos y el motor local en Desktop");}
        if(call!=null){boolean ready=allowed&&(callAvailable||callActive);call.setVisibility(callActive?View.GONE:View.VISIBLE);call.setEnabled(ready);call.setAlpha(ready?1f:0.45f);call.setContentDescription(ready?"Iniciar llamada de voz":"Llamada no disponible: revisa los permisos y el motor local en Desktop");}
        if (!allowed) {
            if(progressCard!=null)progressCard.setVisibility(View.GONE);
            if(mediaDialog!=null)mediaDialog.dismiss();
            if(finix!=null)finix.activity("idle");
            feed.removeAllViews();renderedRows.clear();rowEnds.clear();
            last = "";
            // Keep the unsent draft in RAM through transient network failures.
        }
    }
    private void armWatch(){
        if(authorized)notice(ReplyWatch.arm(this,visibleSeq)?"Aviso activado":"Revisa los permisos de notificaciones.");
    }
    private void pickPhoto(){
        if(!authorized||!photoAvailable){
            new AlertDialog.Builder(this).setTitle("Imagen local no disponible")
                .setMessage("Necesitas un Host con imágenes móviles, un modelo local y una vinculación que incluya ese permiso.")
                .setPositiveButton("Cerrar",null).show();return;
        }
        PhoneTools.pick(this,PhoneTools.PHOTO);
    }
    private void preparePhoto(android.net.Uri uri){
        final int current=epoch;
        worker.execute(()->{
            try{
                byte[] jpeg=PhoneTools.prepareImage(this,uri);
                ui.post(()->{
                    if(current!=epoch||!active||!authorized||!photoAvailable||callActive||capture!=null)return;
                    LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setPadding(dp(20),dp(8),dp(20),0);
                    ImageView preview=new ImageView(this);preview.setImageBitmap(BitmapFactory.decodeByteArray(jpeg,0,jpeg.length));
                    panel.addView(preview,new LinearLayout.LayoutParams(-1,dp(180)));
                    EditText prompt=new EditText(this);prompt.setHint("¿Qué quieres comprobar?");
                    prompt.setText(field.getText().length()>0?field.getText():"Describe esta imagen.");
                    prompt.setMaxLines(4);panel.addView(prompt);
                    AlertDialog review=new AlertDialog.Builder(this).setTitle("Compartir con Bestia")
                        .setMessage("Se enviará esta copia reducida sin metadatos y tu pregunta al chat vinculado.")
                        .setView(panel).setNegativeButton("Cancelar",null).setPositiveButton("Enviar",null).create();
                    review.setOnDismissListener(d->java.util.Arrays.fill(jpeg,(byte)0));review.show();
                    review.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
                        String question=prompt.getText().toString().trim();
                        if(question.isEmpty()||question.length()>500){prompt.setError("Escribe entre 1 y 500 caracteres");return;}
                        if(!active||epoch!=current||!authorized||!photoAvailable||sending)return;
                        String payload=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(jpeg);
                        review.dismiss();sendAction("chat.photo",question,payload);
                    });
                });
            }catch(Exception error){ui.post(()->{if(current==epoch)notice("No pude preparar la imagen. Elige una foto estática más pequeña.");});}
        });
    }
    private boolean canOpenComposerAction(){
        if(!active||callActive||callConnecting||capture!=null){notice("Termina la llamada o la nota antes de salir.");return false;}
        return true;
    }
    private void composerMenu(View anchor){
        PopupMenu menu=new PopupMenu(this,anchor);
        menu.getMenu().add("Dot de ChatGPT").setOnMenuItemClickListener(item->{
            if(canOpenComposerAction())DotPanel.show(this,prefs,field);return true;
        });
        menu.getMenu().add("Agregar imagen o captura").setOnMenuItemClickListener(item->{
            if(canOpenComposerAction())pickPhoto();return true;
        });
        menu.getMenu().add("Explorar archivos locales").setOnMenuItemClickListener(item->{
            if(canOpenComposerAction())PhoneTools.pick(this,PhoneTools.DOCUMENT);return true;
        });
        menu.show();
    }
    private void phoneActions(){
        String[] actions={"Compartir borrador…","Permisos de PHOENIX","Diagnóstico del teléfono","Actualización firmada",
            "Enviar imagen o captura a Bestia…","Explorar archivos locales…","Preparar WhatsApp…","Crear evento de calendario…",
            "Administrar aplicaciones","Configurar notificaciones"};
        new AlertDialog.Builder(this).setTitle("En este teléfono").setItems(actions,(dialog,index)->{
            if(!active||callActive||callConnecting||capture!=null){notice("Termina la llamada o la nota antes de salir.");return;}
            try{
                switch(index){
                    case 0:
                        String draft=field.getText().toString().trim();
                        if(draft.isEmpty()){notice("Escribe primero el borrador en el chat.");return;}
                        new AlertDialog.Builder(this).setTitle("Revisa el texto antes de compartir").setMessage(draft)
                            .setNegativeButton("Cancelar",null).setPositiveButton("Elegir app",(d,w)->{
                                if(!active||callActive||!draft.equals(field.getText().toString().trim()))return;
                                android.content.Intent send=new android.content.Intent(android.content.Intent.ACTION_SEND)
                                    .setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT,draft);
                                try{startActivity(android.content.Intent.createChooser(send,"Elige la app y el destinatario"));}
                                catch(android.content.ActivityNotFoundException ex){notice("No hay aplicaciones compatibles.");}
                            }).show();
                        break;
                    case 1:startActivity(new android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        android.net.Uri.parse("package:"+getPackageName())));break;
                    case 2:
                        new AlertDialog.Builder(this).setTitle("Diagnóstico local")
                            .setMessage(PhoneTools.diagnostics(this))
                            .setPositiveButton("Cerrar",null).show();break;
                    case 3:checkUpdate(true);break;
                    case 4:pickPhoto();break;
                    case 5:PhoneTools.pick(this,PhoneTools.DOCUMENT);break;
                    case 6:case 7:PhoneTools.draft(this,field.getText().toString().trim(),index==6);break;
                    case 8:startActivity(new android.content.Intent(android.provider.Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS));break;
                    case 9:startActivity(new android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,getPackageName()));break;
                }
            }catch(RuntimeException unavailable){notice("Esta acción no está disponible en tu teléfono.");}
        }).show();
    }

    private void refresh() {
        ui.removeCallbacks(poll);
        if (!active || reading || capture != null && !callActive || !prefs.contains("target")) return;
        reading = true;
        int current = epoch;
        worker.execute(() -> {
            try {
                JSONObject reply = channel.request("session.read",null);
                if(reply.optBoolean("deleted")){
                    if(current!=epoch)return;
                    authorized=false;
                    channel.replaceDeleted(reply);
                    ui.post(()->{
                        if(current!=epoch)return;
                        reading=false;sending=false;authorized=false;
                        endCall();ReplyWatch.cancel(this);
                        if(mediaDialog!=null)mediaDialog.dismiss();
                        show();
                        notice("Conversación eliminada en Desktop · Chat nuevo");
                    });
                    return;
                }
                JSONArray rows = reply.getJSONArray("messages");
                String state = reply.getString("status");
                ui.post(() -> {
                    reading = false;
                    if (!active || current != epoch) return;
                    if(!autoAttempted&&reply.optBoolean("callAvailable")&&prefs.getBoolean("localVoice",true)
                        &&!LocalVoice.installed(this)&&!getSystemService(android.net.ConnectivityManager.class).isActiveNetworkMetered()){
                        autoAttempted=true;downloadVoice();
                    }
                    photoAvailable=reply.optBoolean("photoAvailable");voiceAvailable=reply.optBoolean("voiceAvailable"); mediaAvailable=reply.optBoolean("mediaAvailable"); callAvailable=reply.optBoolean("callAvailable");
                    if(callActive&&!callAvailable)endCall();
                    visibleSeq=ReplyWatch.latest(rows);
                    if(ReplyWatch.enabled(prefs)&&ReplyWatch.hasReply(reply,prefs.getLong("watchAfter",Long.MAX_VALUE)))ReplyWatch.cancel(this);
                    displayProgress(reply.optJSONObject("progress"),state);
                    access(true, state.equals("running"));
                    notice(state.equals("running") ? "En curso   ·   Puedes dar indicaciones" : "Conectado   ·   PC");
                    if(callActive){
                        readFailures=0;
                        spokenAfter=Math.max(spokenAfter,reply.optInt("voiceAfter",spokenAfter));
                        if(awaitingReply&&!callSpeaking&&audioPlayer==null&&(earlyVoice||"idle".equals(state)))playCallReply(rows,state);
                        if("running".equals(state))reportActivity(reply.optJSONObject("progress"));
                    }
                    String next = rows.toString();
                    if (!next.equals(last)) {
                        last = next;
                        boolean tail = followTail;renderingFeed=true;
                        int common=0;
                        while(common<rows.length()&&common<renderedRows.size()&&
                            renderedRows.get(common).equals(String.valueOf(rows.opt(common))))common++;
                        int keep=common==0?0:rowEnds.get(common-1);
                        if(keep<feed.getChildCount())feed.removeViews(keep,feed.getChildCount()-keep);
                        rowEnds.subList(common,rowEnds.size()).clear();
                        renderedRows.subList(common,renderedRows.size()).clear();
                        for (int i=common;i<rows.length();i++) {
                            JSONObject row = rows.optJSONObject(i);
                            if (row == null) continue;
                            boolean mine = "user".equals(row.optString("role"));
                            boolean delivery = "delivery".equals(row.optString("role"));
                            TextView author=label(delivery ? row.optString("title") : mine ? ("android".equals(row.optString("origin"))?"Tú · Android":"host".equals(row.optString("origin"))?"Tú · Host":"Tú") : "PHOENIX",delivery ? 18 : 12,mine ? GRAY : FIRE,true);
                            author.setGravity(mine?Gravity.END:Gravity.START);
                            author.setPadding(dp(4),dp(14),dp(4),dp(4));feed.addView(author);
                            String messageText=row.optString("text");
                            if(!messageText.isEmpty()){
                                View line;
                                if(mine){TextView plain=label(messageText,15,INK,false);plain.setTextIsSelectable(true);plain.setLineSpacing(dp(3),1);line=plain;}
                                else line=MobileMarkdown.render(this,messageText);
                                if(mine){
                                    GradientDrawable bubble=panel(0xffffe8d8,20);
                                    float r=dp(20),tip=dp(6);
                                    bubble.setCornerRadii(new float[]{r,r,tip,tip,r,r,r,r});
                                    line.setBackground(bubble);line.setPadding(dp(16),dp(12),dp(16),dp(12));
                                    LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(-2,-2);
                                    params.gravity=Gravity.END;params.setMarginStart(dp(38));feed.addView(line,params);
                                }else{
                                    line.setPadding(dp(4),dp(2),dp(4),dp(8));feed.addView(line);
                                }
                            }
                            JSONArray media = row.optJSONArray("media");
                            if(media!=null)for(int k=0;k<media.length();k++)attachment(media.optJSONObject(k));
                            JSONArray figures = row.optJSONArray("figures");
                            if (delivery && figures != null) {
                                for (int k=0; k<figures.length(); k++) figure(figures.optJSONObject(k));
                            }
                            renderedRows.add(row.toString());
                            rowEnds.add(feed.getChildCount());
                        }
                        scroll.post(()->{if(tail)moveToTail();renderingFeed=false;});
                    }
                    ui.postDelayed(poll,awaitingReply?300:state.equals("running")?750:PhoneTools.conserve(this)?8000:3000);
                });
            } catch (Exception e) {
                ui.post(() -> {
                    reading = false;
                    if (!active || current != epoch) return;
                    if(callActive&&e instanceof java.io.IOException&&!(e instanceof javax.net.ssl.SSLException)&&!(e instanceof Channel.AccessRejected)&&++readFailures<=3){
                        callNotice("Recuperando la conexión…","thinking");ui.postDelayed(poll,1200);return;
                    }
                    voiceAvailable=false;callAvailable=false; if(callActive||callConnecting)endCall();if(capture!=null)capture.cancel(); access(false, false);
                    String suffix = "";
                    try { suffix = new JSONObject(prefs.getString("target","")).getString("deviceId").substring(0,8); }
                    catch (Exception ignored) { }
                    notice(e instanceof Channel.AccessRejected?"Confirma el dispositivo en Desktop → Conectar móvil. Si no aparece, vincula con un QR nuevo · " + suffix:"Reconectando al PC. Comprueba Tailscale y el acceso privado · " + suffix);
                    ui.postDelayed(poll,5000);
                });
            }
        });
    }
    private AlertDialog mediaDialog;
    private void attachment(JSONObject ref) {
        if(ref==null)return;
        String name=ref.optString("name","Adjunto"),type=ref.optString("mediaType","");
        Button open=button((type.startsWith("audio/")?"Reproducir ":"Abrir ")+name,false);
        open.setContentDescription("Abrir adjunto "+name);
        open.setEnabled(mediaAvailable);
        feed.addView(open);
        open.setOnClickListener(v->{
            if(!active||!authorized||!mediaAvailable)return;
            int current=epoch;open.setEnabled(false);notice("Cargando adjunto privado…");
            worker.execute(()->{
                try {
                    byte[] bytes=MobileAttachment.fetch(channel,ref,()->active&&authorized&&current==epoch);
                    ui.post(()->{
                        open.setEnabled(authorized&&mediaAvailable);
                        if(active&&authorized&&current==epoch)showAttachment(name,type,bytes);
                    });
                }catch(Exception ex){ui.post(()->{open.setEnabled(authorized&&mediaAvailable);notice("No se pudo abrir ese adjunto.");});}
            });
        });
    }
    private void showAttachment(String name,String type,byte[] bytes) {
        if(mediaDialog!=null)mediaDialog.dismiss();
        try{
            LinearLayout content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);
            content.setPadding(dp(12),dp(8),dp(12),dp(8));
            if(type.startsWith("image/")) {
                BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;
                BitmapFactory.decodeByteArray(bytes,0,bytes.length,bounds);
                if(bounds.outWidth<=0||bounds.outHeight<=0)throw new IllegalStateException();
                BitmapFactory.Options opts=new BitmapFactory.Options();
                opts.inSampleSize=Math.max(1,Math.max(bounds.outWidth,bounds.outHeight)/1800+1);
                Bitmap bitmap=BitmapFactory.decodeByteArray(bytes,0,bytes.length,opts);
                if(bitmap==null)throw new IllegalStateException();
                ImageView img=new ImageView(this);img.setAdjustViewBounds(true);img.setImageBitmap(bitmap);
                content.addView(img);mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton("Cerrar",null).create();
                mediaDialog.setOnDismissListener(v->bitmap.recycle());
            } else if(type.equals("text/plain")) {
                ScrollView sc=new ScrollView(this);TextView text=label(new String(bytes,java.nio.charset.StandardCharsets.UTF_8).substring(0,Math.min(new String(bytes,java.nio.charset.StandardCharsets.UTF_8).length(),16000)),15,INK,false);
                text.setTextIsSelectable(true);sc.addView(text);content.addView(sc);
                mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton("Cerrar",null).create();
            } else if(type.startsWith("audio/")||type.startsWith("video/")||type.equals("application/pdf")) {
                java.io.File file=java.io.File.createTempFile("private-media-",".bin",getCacheDir());
                try(java.io.FileOutputStream out=new java.io.FileOutputStream(file)){out.write(bytes);}
                if(type.equals("application/pdf")){
                    android.os.ParcelFileDescriptor fd=android.os.ParcelFileDescriptor.open(file,android.os.ParcelFileDescriptor.MODE_READ_ONLY);
                    android.graphics.pdf.PdfRenderer pdf=new android.graphics.pdf.PdfRenderer(fd);
                    ImageView image=new ImageView(this);image.setAdjustViewBounds(true);content.addView(image);
                    LinearLayout row=new LinearLayout(this); Button prev=button("Anterior",false),next=button("Siguiente",false);
                    TextView pageLabel=label("",12,GRAY,false);row.addView(prev);row.addView(pageLabel,new LinearLayout.LayoutParams(0,-2,1));row.addView(next);content.addView(row);
                    int[] page={0}; Bitmap[] rendered={null};
                    Runnable render=()->{
                        if(rendered[0]!=null){image.setImageDrawable(null);rendered[0].recycle();}
                        try(android.graphics.pdf.PdfRenderer.Page p=pdf.openPage(page[0])){
                            int w=Math.min(1200,Math.max(1,getResources().getDisplayMetrics().widthPixels-80));
                            int h=Math.max(1,(int)((long)w*p.getHeight()/p.getWidth()));
                            if(h>2500)h=2500;
                            rendered[0]=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);rendered[0].eraseColor(Color.WHITE);
                            p.render(rendered[0],null,null,android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                            image.setImageBitmap(rendered[0]);pageLabel.setText((page[0]+1)+" / "+pdf.getPageCount());
                            prev.setEnabled(page[0]>0);next.setEnabled(page[0]+1<pdf.getPageCount());
                        }
                    };
                    prev.setOnClickListener(v->{if(page[0]>0){page[0]--;render.run();}});
                    next.setOnClickListener(v->{if(page[0]+1<pdf.getPageCount()){page[0]++;render.run();}});
                    render.run();
                    mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton("Cerrar",null).create();
                    mediaDialog.setOnDismissListener(v->{if(rendered[0]!=null)rendered[0].recycle();pdf.close();file.delete();});
                }else if(type.startsWith("audio/")){
                    android.media.MediaPlayer player=new android.media.MediaPlayer();
                    player.setAudioAttributes(new android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA).setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC).build());
                    TextView elapsed=label("Preparando audio…",14,GRAY,false);content.addView(elapsed);
                    SeekBar seek=new SeekBar(this);seek.setEnabled(false);content.addView(seek);
                    Button play=button("Reproducir",true);play.setEnabled(false);content.addView(play);
                    final boolean[] closed={false},ready={false};
                    Runnable tick=new Runnable(){public void run(){if(closed[0]||!ready[0])return;try{int position=player.getCurrentPosition(),length=player.getDuration();seek.setProgress(position);elapsed.setText(audioTime(position)+" / "+audioTime(length));if(player.isPlaying())ui.postDelayed(this,250);}catch(IllegalStateException ignored){}}};
                    player.setOnPreparedListener(mp->{if(closed[0])return;ready[0]=true;seek.setMax(mp.getDuration());seek.setEnabled(true);play.setEnabled(true);tick.run();});
                    player.setOnCompletionListener(mp->{play.setText("Reproducir");tick.run();});
                    player.setOnErrorListener((mp,a,b)->{ready[0]=false;play.setEnabled(false);seek.setEnabled(false);elapsed.setText("No se pudo reproducir este audio");return true;});
                    seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){public void onStartTrackingTouch(SeekBar bar){}public void onStopTrackingTouch(SeekBar bar){if(ready[0]&&!closed[0]){player.seekTo(bar.getProgress());tick.run();}}public void onProgressChanged(SeekBar bar,int progress,boolean user){if(user&&ready[0])elapsed.setText(audioTime(progress)+" / "+audioTime(bar.getMax()));}});
                    play.setOnClickListener(v->{if(!ready[0]||closed[0])return;if(player.isPlaying()){player.pause();play.setText("Reproducir");}else{player.start();play.setText("Pausar");tick.run();}});
                    mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton("Cerrar",null).create();
                    mediaDialog.setOnDismissListener(v->{closed[0]=true;ui.removeCallbacks(tick);player.release();file.delete();});
                    try{player.setDataSource(file.getAbsolutePath());player.prepareAsync();}catch(Exception ex){player.release();closed[0]=true;file.delete();throw ex;}
                }else{
                    VideoView video=new VideoView(this);video.setVideoPath(file.getAbsolutePath());
                    MediaController controller=new MediaController(this);controller.setAnchorView(video);video.setMediaController(controller);
                    content.addView(video,new LinearLayout.LayoutParams(-1,dp(245)));
                    Button play=button("Reproducir",true);content.addView(play);play.setOnClickListener(v->{if(video.isPlaying()){video.pause();play.setText("Reproducir");}else{video.start();play.setText("Pausar");}});
                    mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton("Cerrar",null).create();
                    mediaDialog.setOnDismissListener(v->{video.stopPlayback();file.delete();});
                }
            } else {
                mediaDialog=new AlertDialog.Builder(this).setTitle(name).setMessage("Archivo recibido y verificado. La vista nativa para este formato aún no está disponible.").setPositiveButton("Cerrar",null).create();
            }
            mediaDialog.show();
        }catch(Exception ex){notice("No se pudo mostrar el archivo.");}
        finally{java.util.Arrays.fill(bytes,(byte)0);}
    }
    private void moveToTail(){if(scroll==null||feed==null)return;boolean previous=renderingFeed;renderingFeed=true;scroll.scrollTo(0,Math.max(0,chatTimeline.getHeight()-scroll.getHeight()));if(latest!=null)latest.setVisibility(View.GONE);followTail=true;renderingFeed=previous;}
    private static String audioTime(int milliseconds){int seconds=Math.max(0,milliseconds/1000);return String.format(java.util.Locale.ROOT,"%d:%02d",seconds/60,seconds%60);}
    private void toggleScreenCapture(){
        if(screenCaptureAllowed){prefs.edit().putBoolean("allow_screenshots",false).apply();screenCaptureAllowed=false;getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);notice("Capturas protegidas");return;}
        new AlertDialog.Builder(this).setTitle("Permitir capturas de prueba").setMessage("La pantalla puede contener conversaciones privadas. Podrás volver a protegerla desde este menú. La invitación y el acceso seguirán protegidos.").setNegativeButton("Cancelar",null).setPositiveButton("Permitir",(dialog,which)->{prefs.edit().putBoolean("allow_screenshots",true).apply();screenCaptureAllowed=true;getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);notice("Capturas permitidas");}).show();
    }
    private void displayProgress(JSONObject progress,String state) {
        boolean running="running".equals(state);
        String activity=progress==null?(running?"preparing":"idle"):progress.optString("activity","idle");
        if(finix!=null)finix.activity(activity.equals("searching-tools")?"searching":activity);
        if(progressCard==null)return;
        JSONObject summary=progress==null?null:progress.optJSONObject("summary");
        String title=summary==null?"":summary.optString("title"),paragraph=summary==null?"":summary.optString("paragraph");
        if(!running){progressCard.setVisibility(View.GONE);return;}
        boolean wasHidden=progressCard.getVisibility()!=View.VISIBLE;progressCard.setVisibility(View.VISIBLE);progressIndicator.setVisibility(View.VISIBLE);if(wasHidden&&followTail)scroll.post(this::moveToTail);
        if(title.isEmpty()||paragraph.isEmpty()){
            final boolean observedTool=!activity.equals("thinking")&&!activity.equals("preparing")&&!activity.equals("idle");
            progressTitle.setVisibility(observedTool?View.VISIBLE:View.GONE);
            if(observedTool)progressTitle.setText(activityLabel(activity));
            progressIndicator.setContentDescription(activityLabel(activity));progressBody.setVisibility(View.GONE);
        }else{
            progressTitle.setVisibility(View.VISIBLE);
            progressTitle.setText(activity.equals("thinking")?title:"Último avance · "+activityLabel(activity));
            progressBody.setText(paragraph);progressBody.setVisibility(View.VISIBLE);
        }
    }
    private String activityLabel(String value){switch(value){case "searching-tools":return "Buscando herramientas";case "searching":return "Buscando fuentes";case "browsing":return "Navegando";case "reading":return "Leyendo";case "writing":return "Escribiendo";case "executing":return "Ejecutando";case "verifying":return "Verificando";case "generating-image":return "Generando imagen";case "running-tools":return "Herramientas en ejecución";case "thinking":return "Actividad de razonamiento";default:return "Preparando respuesta";}}
    private final Runnable ringLoop=new Runnable(){public void run(){if(!callConnecting||ringTone==null)return;ringTone.startTone(android.media.ToneGenerator.TONE_SUP_RINGTONE,1100);ui.postDelayed(this,2600);}};
    private void stopRing(){ui.removeCallbacks(ringLoop);if(ringTone!=null){ringTone.stopTone();ringTone.release();ringTone=null;}}
    private void callNotice(String message,String activity){if(callStatus!=null)callStatus.setText(message);if(callAvatar!=null)callAvatar.activity(activity);notice(message);}
    private void selectCallView(boolean chat,boolean save){
        if(callScreen==null)return;
        chatView=chat;
        if(save)prefs.edit().putBoolean("callWithChat",chat).apply();
        if(callBar.getParent()!=null)((ViewGroup)callBar.getParent()).removeView(callBar);
        switchView.setText(chat?"Ver a Finix":"Ver chat");
        if(chat){
            root.addView(callBar,Math.min(1,root.getChildCount()),new LinearLayout.LayoutParams(-1,dp(58)));
            callScreen.hide();
        }else{
            if(field!=null)getSystemService(android.view.inputmethod.InputMethodManager.class)
                .hideSoftInputFromWindow(field.getWindowToken(),0);
            callHome.addView(callBar,new LinearLayout.LayoutParams(-1,dp(64)));
            callScreen.show();callScreen.getWindow().setLayout(-1,-1);
        }
    }
    private TextView callButton(String name){
        TextView v=label(name,14,FIRE,true);v.setGravity(Gravity.CENTER);v.setMinHeight(dp(46));
        v.setBackground(panel(0xfff4e8df,20));v.setClickable(true);v.setFocusable(true);
        return v;
    }
    private void chooseOutput(){
        if(audioManager==null||!callActive)return;
        AlertDialog.Builder menu=new AlertDialog.Builder(this).setTitle("Salida de la llamada");
        if(Build.VERSION.SDK_INT>=31){
            java.util.List<android.media.AudioDeviceInfo> devices=audioManager.getAvailableCommunicationDevices();
            String[] names=new String[devices.size()];
            int selected=-1;
            android.media.AudioDeviceInfo current=audioManager.getCommunicationDevice();
            for(int i=0;i<devices.size();i++){
                android.media.AudioDeviceInfo d=devices.get(i);
                if(current!=null&&current.getId()==d.getId())selected=i;
                switch(d.getType()){
                    case android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER:names[i]="Altavoz";break;
                    case android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE:names[i]="Auricular del teléfono";break;
                    case android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
                    case android.media.AudioDeviceInfo.TYPE_BLE_HEADSET:names[i]="Bluetooth · "+d.getProductName();break;
                    default:names[i]=d.getProductName().toString();
                }
            }
            menu.setSingleChoiceItems(names,selected,(dialog,i)->{
                dialog.dismiss();if(!callActive||audioManager==null)return;
                try{if(audioManager.setCommunicationDevice(devices.get(i)))return;}catch(RuntimeException ignored){}
                callNotice("No se pudo cambiar la salida de audio","idle");
            });
        }else{
            menu.setSingleChoiceItems(new String[]{"Altavoz","Auricular o salida del sistema"},audioManager.isSpeakerphoneOn()?0:1,
                (dialog,i)->{dialog.dismiss();if(callActive&&audioManager!=null)audioManager.setSpeakerphoneOn(i==0);});
        }
        menu.setNegativeButton("Cancelar",null).show();
    }
    private void openCallScreen(){
        callScreen=new Dialog(this,android.R.style.Theme_Material_Light_NoActionBar);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        callScreen.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(!screenCaptureAllowed)callScreen.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout content=callHome=new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);content.setGravity(Gravity.CENTER);
        content.setPadding(dp(16),dp(36),dp(16),dp(36));content.setBackgroundColor(PAPER);
        TextView brand=label("PHOENIX  ·  VOZ PRIVADA",12,FIRE,true);brand.setLetterSpacing(.12f);content.addView(brand);
        callAvatar=new FinixView(this);
        content.addView(callAvatar,new LinearLayout.LayoutParams(dp(232),0,1));
        content.addView(label("Finix",32,INK,true));
        callStatus=label("Llamando a Finix…",16,GRAY,false);callStatus.setGravity(Gravity.CENTER);content.addView(callStatus);
        TextView interrupt=label("Interrumpir respuesta",15,FIRE,true);
        interrupt.setGravity(Gravity.CENTER);interrupt.setPadding(dp(12),dp(16),dp(12),dp(16));
        interrupt.setOnClickListener(v->{awaitingReply=false;replyStarted=false;if(audioPlayer!=null)audioPlayer.cancel();else if(!callMuted)startVoice();});
        content.addView(interrupt);
        android.widget.CheckBox duplex=new android.widget.CheckBox(this);
        duplex.setText("Interrumpir con mi voz");duplex.setTextColor(INK);duplex.setChecked(prefs.getBoolean("duplex",false));
        duplex.setOnCheckedChangeListener((button,enabled)->{
            prefs.edit().putBoolean("duplex",enabled).apply();
            if(audioPlayer==null||!callActive)return;
            if(enabled&&!callMuted)startVoice();
            if(!enabled&&capture!=null&&!callSpeaking){capture.cancelWithoutHost();capture=null;captureToken++;}
        });
        content.addView(duplex);
        callBar=new LinearLayout(this);callBar.setGravity(Gravity.CENTER_VERTICAL);
        elapsedCall=new Chronometer(this);elapsedCall.setTextSize(13);elapsedCall.setTextColor(GRAY);
        elapsedCall.setBase(SystemClock.elapsedRealtime());elapsedCall.setGravity(Gravity.CENTER);
        callBar.addView(elapsedCall,new LinearLayout.LayoutParams(dp(54),-1));
        switchView=callButton("Ver chat");switchView.setOnClickListener(v->selectCallView(!chatView,true));
        callBar.addView(switchView,new LinearLayout.LayoutParams(0,dp(46),1.35f));
        audioChoice=callButton("Audio");audioChoice.setOnClickListener(v->chooseOutput());
        LinearLayout.LayoutParams audioParams=new LinearLayout.LayoutParams(0,dp(46),1);
        audioParams.setMargins(dp(4),0,dp(4),0);callBar.addView(audioChoice,audioParams);
        callMic=new MobileIconButton(this,MobileIconButton.Glyph.MICROPHONE,FIRE);
        callMic.setBackground(panel(0xfff4e8df,24));callMic.setContentDescription("Silenciar micrófono");
        callMic.setEnabled(false);callMic.setOnClickListener(v->toggleVoice());
        callBar.addView(callMic,new LinearLayout.LayoutParams(dp(48),dp(48)));
        MobileIconButton hang=new MobileIconButton(this,MobileIconButton.Glyph.END_CALL,Color.WHITE);
        hang.setBackground(panel(0xffb93432,24));hang.setContentDescription("Colgar");hang.setOnClickListener(v->endCall());
        LinearLayout.LayoutParams endParams=new LinearLayout.LayoutParams(dp(48),dp(48));endParams.setMargins(dp(4),0,0,0);
        callBar.addView(hang,endParams);
        callScreen.setContentView(content);callScreen.setOnCancelListener(d->endCall());
        selectCallView(prefs.getBoolean("callWithChat",false),false);callAvatar.activity("preparing");
    }
    private void toggleCall(){
        if(callActive||callConnecting){endCall();return;}
        if(!active||!authorized||!callAvailable)return;
        if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED){callPermissionPending=true;requestingMic=true;requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO},31);return;}
        beginCall();
    }
    private void beginCall(){
        if(!active||!authorized||!callAvailable||callActive||callConnecting)return;
        callConnecting=true;callMuted=false;callSpeaking=false;callCycle++;call.setEnabled(false);int current=epoch,round=callCycle;openCallScreen();
        readFailures=0;
        if(prefs.getBoolean("localVoice",true)){
            if(LocalVoice.installed(this))warmVoice(round);
            else if(!getSystemService(android.net.ConnectivityManager.class).isActiveNetworkMetered())downloadVoice();
            else notice("Voz local pendiente de Wi-Fi · Puedes descargarla desde el menú");
        }
        try{ringTone=new android.media.ToneGenerator(android.media.AudioManager.STREAM_MUSIC,45);ringLoop.run();}catch(Exception ignored){}
        worker.execute(()->{
            try{
                JSONObject result=channel.request("voice.start",null);
                ui.post(()->{
                    if(!active||current!=epoch||round!=callCycle||!callConnecting){worker.execute(()->{try{channel.request("voice.end",null);}catch(Exception ignored){}});return;}
                    stopRing();callConnecting=false;callActive=true;awaitingReply=false;replyStarted=false;earlyVoice=result.optBoolean("earlyVoice");spokenAfter=result.optInt("after",0);routeSpeaker();
                    call.glyph(MobileIconButton.Glyph.END_CALL);call.setContentDescription("Finalizar llamada");call.setEnabled(true);voice.setEnabled(true);call.setVisibility(View.GONE);voice.setVisibility(View.GONE);elapsedCall.setBase(SystemClock.elapsedRealtime());elapsedCall.start();if(callMic!=null)callMic.setEnabled(true);
                    try{android.media.ToneGenerator ack=new android.media.ToneGenerator(android.media.AudioManager.STREAM_MUSIC,35);ack.startTone(android.media.ToneGenerator.TONE_PROP_ACK,180);ui.postDelayed(ack::release,250);}catch(Exception ignored){}
                    callNotice("Preparando el micrófono…","idle");ui.postDelayed(()->{if(callActive&&round==callCycle)startVoice();},250);
                });
            }catch(Exception ex){ui.post(()->{endCall();notice("No se pudo iniciar la llamada local. Comprueba la conexión.");});}
        });
    }
    private void endCall(){
        if(!callActive&&!callConnecting&&callScreen==null)return;
        if(localVoice!=null){LocalVoice old=localVoice;localVoice=null;new Thread(old::close).start();}
        boolean wasActive=callActive;callConnecting=false;callActive=false;awaitingReply=false;replyStarted=false;earlyVoice=false;callCycle++;callSpeaking=false;stopRing();restoreAudioRoute();
        if(capture!=null){capture.cancelWithoutHost();capture=null;captureToken++;}if(audioPlayer!=null){audioPlayer.cancelWithoutHost();audioPlayer=null;playbackTicket++;}
        if(callAvatar!=null){callAvatar.destroy();callAvatar=null;}
        if(callScreen!=null){Dialog dialog=callScreen;callScreen=null;dialog.dismiss();}callStatus=null;callMic=null;
        if(elapsedCall!=null)elapsedCall.stop();
        if(callBar!=null&&callBar.getParent()!=null)((ViewGroup)callBar.getParent()).removeView(callBar);
        callBar=null;callHome=null;switchView=null;audioChoice=null;elapsedCall=null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(call!=null){call.glyph(MobileIconButton.Glyph.CALL);call.setContentDescription("Iniciar llamada de voz");call.setVisibility(View.VISIBLE);call.setEnabled(authorized&&callAvailable);}
        if(voice!=null){voice.setVisibility(View.VISIBLE);voice.setEnabled(authorized&&voiceAvailable);}
        if(wasActive)worker.execute(()->{try{channel.request("voice.end",null);}catch(Exception ignored){}});
        if(active){notice("Llamada finalizada");if(pendingUpdate!=null&&announcedVersion!=pendingUpdate.code)showUpdate();}
    }
    private void routeSpeaker(){
        try{audioManager=(android.media.AudioManager)getSystemService(AUDIO_SERVICE);if(audioManager==null)return;
            previousAudioMode=audioManager.getMode();previousSpeaker=audioManager.isSpeakerphoneOn();
            if(Build.VERSION.SDK_INT>=31)previousDevice=audioManager.getCommunicationDevice();
            audioManager.setMode(android.media.AudioManager.MODE_IN_COMMUNICATION);
            if(Build.VERSION.SDK_INT>=31){for(android.media.AudioDeviceInfo device:audioManager.getAvailableCommunicationDevices())if(device.getType()==android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER){audioManager.setCommunicationDevice(device);break;}}
            else audioManager.setSpeakerphoneOn(true);
        }catch(Exception ignored){}
    }
    private void restoreAudioRoute(){if(audioManager==null)return;try{if(Build.VERSION.SDK_INT>=31){audioManager.clearCommunicationDevice();if(previousDevice!=null)audioManager.setCommunicationDevice(previousDevice);}else audioManager.setSpeakerphoneOn(previousSpeaker);audioManager.setMode(previousAudioMode);}catch(Exception ignored){}audioManager=null;previousDevice=null;}
    private void playCallReply(JSONArray rows,String state){
        // Old Hosts only support the final idle response. New Hosts can speak
        // committed, visible text in chronological order while work continues.
        for(int i=0;i<rows.length();i++){
            JSONObject row=rows.optJSONObject(earlyVoice?i:rows.length()-1-i);
            if(row==null)continue;
            boolean assistant="assistant".equals(row.optString("role"));
            boolean visual="delivery".equals(row.optString("role"))&&row.optBoolean("voiceEligible");
            if(!assistant&&!visual)continue;
            int seq=row.optInt("seq");if(seq<=spokenAfter){if(!earlyVoice)break;continue;}
            if(assistant&&row.optString("text").trim().isEmpty())continue;
            if(!earlyVoice)awaitingReply=false;
            final int current=epoch,round=callCycle,ticket=++playbackTicket;
            if(capture!=null){capture.cancelWithoutHost();capture=null;captureToken++;}
            audioPlayer=new CallAudioPlayer(channel,()->ui.post(()->{
                if(ticket==playbackTicket&&active&&callActive&&round==callCycle&&audioPlayer!=null)callNotice("Finix está hablando","idle");
            }),result->ui.post(()->{
                if(ticket!=playbackTicket)return;audioPlayer=null;
                if(capture!=null&&!callSpeaking){capture.cancelWithoutHost();capture=null;captureToken++;}
                if(current==epoch&&active&&callActive&&round==callCycle){
                    if("Llamada conectada".equals(result)){
                        spokenAfter=Math.max(spokenAfter,seq);replyStarted=true;
                    }else{
                        awaitingReply=false;replyStarted=false;
                        callNotice(result+" · Revisa el chat o pulsa para interrumpir","idle");return;
                    }
                    callNotice(callMuted?"Micrófono silenciado":result,"idle");if(earlyVoice&&awaitingReply){refresh();if(!callMuted)startVoice();}else if(!callMuted)startVoice();}
            }));
            callNotice("Preparando la voz…","thinking");String spoken=assistant?row.optString("spoken",row.optString("text").split("\\n\\s*\\n",2)[0]):"Te dejé el resultado en el chat.";
            audioPlayer.start(seq,localVoice,spoken);if(!callMuted&&prefs.getBoolean("duplex",false))startVoice();return;
        }
        if("idle".equals(state)&&!replyStarted&&android.os.SystemClock.elapsedRealtime()-awaitingSince>90000){
            awaitingReply=false;
            callNotice("Sin respuesta de voz · Revisa el chat o pulsa para interrumpir","idle");return;
        }
        if(earlyVoice&&"idle".equals(state)&&replyStarted){
            awaitingReply=false;replyStarted=false;
            if(!callMuted){callNotice("Te escucho","idle");startVoice();}
        }
    }
    private void toggleVoice(){
        if(callActive){
            callMuted=!callMuted;if(callMic!=null){callMic.glyph(callMuted?MobileIconButton.Glyph.MIC_MUTED:MobileIconButton.Glyph.MICROPHONE);callMic.setContentDescription(callMuted?"Activar micrófono":"Silenciar micrófono");}
            if(callMuted){if(capture!=null){capture.cancel();}callNotice("Micrófono silenciado","idle");}else if(capture==null&&audioPlayer==null){startVoice();}return;
        }
        if(capture!=null){capture.finish();voice.setEnabled(false);notice("Procesando voz.");return;}
        if(!active||!authorized||!voiceAvailable)return;
        if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED){notePermissionPending=true;requestingMic=true;requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO},31);return;}
        startVoice();
    }
    private void resumeMicrophonePermission(){
        if(!active||requestingMic)return;
        if(callPermissionPending){callPermissionPending=false;if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED)beginCall();else notice("Concede el permiso de micrófono para llamar.");}
        if(notePermissionPending){notePermissionPending=false;if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED)startVoice();else notice("Concede el permiso de micrófono para grabar.");}
    }
    @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] grants){
        super.onRequestPermissionsResult(request,permissions,grants);
        if(request==75&&grants.length>0&&grants[0]==android.content.pm.PackageManager.PERMISSION_GRANTED)armWatch();
        if(request==32&&grants.length>0&&grants[0]==android.content.pm.PackageManager.PERMISSION_GRANTED&&active)scanQrCamera();
        if(request==31){requestingMic=false;ui.post(this::resumeMicrophonePermission);}
    }
    private void startVoice(){
        if(capture!=null||!active||!authorized||!(voiceAvailable||callActive)||callActive&&(callMuted||(audioPlayer!=null&&!prefs.getBoolean("duplex",false))))return;
        if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED)return;
        boolean forCall=callActive;int current=epoch,round=callCycle,token=++captureToken;
        if(!forCall){ui.removeCallbacks(poll);voice.glyph(MobileIconButton.Glyph.STOP);voice.setContentDescription("Terminar y enviar nota de voz");submit.setEnabled(false);field.setEnabled(false);notice("Micrófono activo · toca Parar para enviar");}
        else if(audioPlayer==null&&!awaitingReply)callNotice("Ajustando el micrófono…","idle");
        capture=new VoiceCapture(channel,result->ui.post(()->{
            if(token!=captureToken)return;capture=null;callSpeaking=false;
            if(current!=epoch||!active)return;
            if(forCall){if(!callActive||round!=callCycle)return;
                if(result.equals("Voz enviada")){spokenActivity="";lastSpokenProgress=-20000;awaitingReply=true;replyStarted=false;awaitingSince=android.os.SystemClock.elapsedRealtime();callNotice("Finix está procesando tu mensaje…","thinking");if(!callMuted)startVoice();}
                else if(!callMuted)callNotice(result,"idle");
                refresh();if(!callMuted&&audioPlayer==null&&(result.equals("No se detectó voz")||result.equals("Micrófono pausado")))ui.postDelayed(()->{if(callActive&&round==callCycle)startVoice();},250);
            }else{voice.glyph(MobileIconButton.Glyph.MICROPHONE);voice.setContentDescription("Grabar nota de voz");access(authorized,false);notice(result);refresh();}
        }),!forCall,forCall&&audioPlayer!=null,()->ui.post(()->{
            if(forCall&&active&&token==captureToken&&callActive&&round==callCycle&&!callMuted&&capture!=null&&!callSpeaking)
                callNotice(audioPlayer==null?"Te escucho":"Puedes interrumpirme con tu voz","idle");
        }),()->ui.post(()->{
            if(!forCall||token!=captureToken||!callActive||round!=callCycle)return;callSpeaking=true;
            if(awaitingReply&&audioPlayer==null)callNotice("Te escucho","idle");
            if(audioPlayer!=null){
                awaitingReply=false;replyStarted=false;
                // First voice.frame cancels synthesis on the Host. A late voice.cancel
                // would also cancel the new utterance.
                playbackTicket++;audioPlayer.cancelWithoutHost();audioPlayer=null;
            }
            callNotice("Escuchando tu voz","idle");
        }));capture.start();
    }
    private final Runnable poll = this::refresh;
    private final Runnable updatePoll=new Runnable(){public void run(){if(!active)return;checkUpdate(false);ui.postDelayed(this,900000);}};
    private void updateSettings(){
        LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setPadding(dp(24),dp(12),dp(24),dp(12));
        Switch automatic=new Switch(this);automatic.setText("Descargar automáticamente por Wi-Fi");automatic.setChecked(updatePrefs.getBoolean("auto_wifi",true));automatic.setOnCheckedChangeListener((v,checked)->updatePrefs.edit().putBoolean("auto_wifi",checked).apply());panel.addView(automatic);
        panel.addView(label("Busca versiones estables verificadas al abrir la aplicación. Android te pedirá instalarla y conservará esta vinculación.",14,GRAY,false));
        new AlertDialog.Builder(this).setTitle("Actualizaciones de PHOENIX").setView(panel).setNegativeButton("Cerrar",null).setPositiveButton("Buscar ahora",(d,i)->checkUpdate(true)).show();
    }
    private void checkUpdate(boolean manual){
        if(updater==null||!active||callActive||callConnecting)return;
        long now=System.currentTimeMillis();if(!manual&&now-lastUpdateCheck<900000)return;lastUpdateCheck=now;
        if(manual)notice("Buscando actualizaciones seguras…");
        updater.check(updatePrefs.getBoolean("auto_wifi",true)&&updater.wifi(),(release,error)->ui.post(()->{
            if(isFinishing())return;
            if(error!=null){if(manual&&active)notice(error);return;}
            if(release==null){if(manual&&active)notice("Estás usando la última versión estable");return;}
            pendingUpdate=release;if(active&&!callActive&&!callConnecting&&(manual||announcedVersion!=release.code))showUpdate();
        }));
    }
    private void showUpdate(){
        if(pendingUpdate==null||updateDialogOpen||callActive||callConnecting||!active||isFinishing())return;
        AndroidUpdater.Release release=pendingUpdate;announcedVersion=release.code;updateDialogOpen=true;
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("PHOENIX Mobile "+release.version+" disponible")
            .setMessage(release.ready?"La APK estable está descargada y verificada con la firma original. Conserva tu vinculación al instalar.":"Hay una versión estable nueva. Puedes descargarla aquí y Android te solicitará confirmar la instalación.")
            .setNegativeButton("Más tarde",null).setPositiveButton(release.ready?"Instalar":"Descargar",(d,i)->{
                if(release.ready)requestInstall(release);else{notice("Descargando versión estable…");updater.fetch(release,(result,error)->ui.post(()->{if(isFinishing())return;if(error!=null){if(active)notice(error);return;}pendingUpdate=result;if(active&&!callActive&&!callConnecting)showUpdate();}));}
            }).create();dialog.setOnDismissListener(d->updateDialogOpen=false);dialog.show();
    }
    private void requestInstall(AndroidUpdater.Release release){
        if(!updater.canInstall()){pendingInstall=release;try{startActivity(updater.permissionIntent());}catch(Exception e){pendingInstall=null;notice("Android no permite instalar desde esta aplicación.");}return;}
        updater.install(release,intent->ui.post(()->{if(active&&!isFinishing())try{startActivity(intent);}catch(Exception ex){notice("No se pudo abrir el instalador de Android.");}}),error->ui.post(()->{if(active&&!isFinishing())notice(error);}));
    }
    private void resumeUpdate(){
        if(updater==null)return;
        if(pendingInstall!=null){AndroidUpdater.Release release=pendingInstall;pendingInstall=null;if(updater.canInstall())requestInstall(release);else notice("Instalación no autorizada; conservas la versión actual.");}
        else if(pendingUpdate!=null&&announcedVersion!=pendingUpdate.code)showUpdate();
        ui.removeCallbacks(updatePoll);ui.post(updatePoll);
    }

    private void action(String kind,String text) {sendAction(kind,text,null);}
    private void sendAction(String kind,String text,String photo) {
        if (!authorized || sending) return;
        sending = true;
        submit.setEnabled(false);
        int current = epoch;
        worker.execute(() -> {
            try {
                if(current!=epoch||!authorized)return;
                if(photo==null)channel.request(kind,text);
                else channel.request(new JSONObject().put("kind",kind).put("text",text).put("jpeg",photo));
                ui.post(() -> {
                    if (current != epoch) return;
                    if (text != null && text.equals(field.getText().toString().trim())) field.setText("");
                    if(callActive&&"chat.send".equals(kind)){
                        awaitingReply=true;replyStarted=false;spokenActivity="";lastSpokenProgress=-20000;
                        awaitingSince=SystemClock.elapsedRealtime();
                    }
                    sending = false; submit.setEnabled(authorized); refresh();
                });
            } catch (Exception e) {
                ui.post(() -> {
                    if (current != epoch) return;
                    sending = false; submit.setEnabled(authorized);
                    new AlertDialog.Builder(this).setMessage("No recibí confirmación. Revisa el chat antes de repetir.").setPositiveButton("Cerrar",null).show();
                });
            }
        });
    }
    @Override protected void onResume() { super.onResume(); if(finix!=null)finix.onResume(); active=true; screenCaptureAllowed=prefs.contains("target")&&prefs.getBoolean("allow_screenshots",false);if(screenCaptureAllowed)getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); resumeMicrophonePermission();refresh();resumeUpdate(); }
    @Override protected void onPause() { active=false;screenCaptureAllowed=false;getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); if(qrCamera!=null){qrCamera.close();qrCamera=null;} if(!requestingMic)endCall(); if(mediaDialog!=null)mediaDialog.dismiss(); if(finix!=null)finix.onPause(); if(capture!=null) capture.cancel(); ui.removeCallbacks(poll);ui.removeCallbacks(updatePoll); super.onPause(); }
    @Override protected void onDestroy() { epoch++; if(qrCamera!=null){qrCamera.close();qrCamera=null;} endCall(); if(finix!=null)finix.destroy(); if(capture!=null) capture.cancel(); worker.shutdownNow(); super.onDestroy(); }
}
