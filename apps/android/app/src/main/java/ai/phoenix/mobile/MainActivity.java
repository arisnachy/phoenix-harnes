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
    private final ExecutorService attachmentWorker = Executors.newSingleThreadExecutor();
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
    private CallService callService;
    private boolean callBound;
    private final CallService.Observer callObserver=new CallService.Observer(){
        public void changed(CallService.Snapshot snapshot){updateCallView(snapshot);}
        public void sessionRead(JSONObject reply){if(active&&(callActive||callConnecting))renderSessionRead(reply,true);}
    };
    private final android.content.ServiceConnection callConnection=new android.content.ServiceConnection(){
        public void onServiceConnected(android.content.ComponentName name,IBinder binder){
            callService=((CallService.LocalBinder)binder).service();callService.observe(callObserver);
        }
        public void onServiceDisconnected(android.content.ComponentName name){callService=null;callActive=false;callConnecting=false;awaitingReply=false;dismissCallView();if(active)refresh();}
    };
    private boolean callConnecting,requestingMic,callPermissionPending,notePermissionPending,callMuted;
    private int captureToken;
    private LinearLayout callBar,callHome;
    private Chronometer elapsedCall;
    private TextView switchView,audioChoice;
    private boolean chatView;



    private long visibleSeq;
    private int inlinePreviewsInFlight;
    private boolean photoAvailable;
    private boolean voiceAvailable,mediaAvailable,callAvailable,callActive,awaitingReply;




    private String last = "";
    private final java.util.ArrayList<String> renderedRows=new java.util.ArrayList<>();
    private final java.util.ArrayList<Integer> rowEnds=new java.util.ArrayList<>();
    private volatile boolean active, authorized, typingAvailable, sending;
    private long lastTypingPulse=-1;
    private boolean reading;
    private boolean navigationBusy;
    private boolean navigationAvailable;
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
    private boolean copying;
    private String exportText;
    private static final int EXPORT_CHAT=8391;
    private void feedback(String key){Toast.makeText(this,MobileLocale.text(key),Toast.LENGTH_SHORT).show();}
    static String messageBody(JSONObject row){
        StringBuilder text=new StringBuilder();
        if(!row.optString("title").isEmpty())text.append(row.optString("title")).append("\n");
        text.append(row.optString("text"));
        JSONArray figures=row.optJSONArray("figures");
        for(int i=0;figures!=null&&i<figures.length();i++){
            JSONObject figure=figures.optJSONObject(i);
            if(figure==null)continue;
            text.append("\n").append(figure.optString("title"));
            JSONArray rows=figure.optJSONArray("rows");
            for(int r=-1;rows!=null&&r<rows.length();r++){
                JSONArray values=r<0?figure.optJSONArray("labels"):rows.optJSONArray(r);
                if(values==null)continue;
                text.append("\n");
                for(int c=0;c<values.length();c++)text.append(c==0?"":"\t").append(values.optString(c));
            }
            for(String key:new String[]{"caption","source","note"})if(figure.has(key))text.append("\n").append(figure.optString(key));
        }
        JSONArray media=row.optJSONArray("media");
        for(int i=0;media!=null&&i<media.length();i++){
            JSONObject attachment=media.optJSONObject(i);
            if(attachment!=null)text.append("\n[").append(attachment.optString("name",attachment.optString("mediaType",""))).append("]");
        }
        return text.toString();
    }
    static void appendCopyFooter(LinearLayout feed,JSONObject row,boolean mine,java.util.function.Consumer<String> copy){
        if(row.optString("text").isEmpty()&&!row.has("figures")&&!row.has("media")&&row.optString("title").isEmpty())return;
        android.content.Context context=feed.getContext();
        int size=Math.round(48*context.getResources().getDisplayMetrics().density);
        ImageButton icon=new ImageButton(context,null,android.R.attr.borderlessButtonStyle){
            private final Paint pen=new Paint(Paint.ANTI_ALIAS_FLAG);
            @Override protected void onDraw(Canvas canvas){
                super.onDraw(canvas);
                canvas.save();
                canvas.scale(getWidth()/48f,getHeight()/48f);
                pen.setColor(GRAY);
                pen.setStyle(Paint.Style.STROKE);
                pen.setStrokeWidth(2f);
                pen.setStrokeCap(Paint.Cap.ROUND);
                canvas.drawRoundRect(13,19,28,34,3.5f,3.5f,pen);
                Path rear=new Path();
                rear.moveTo(19,19);rear.lineTo(19,16.5f);
                rear.quadTo(19,13,22.5f,13);rear.lineTo(30.5f,13);
                rear.quadTo(34,13,34,16.5f);rear.lineTo(34,24.5f);
                rear.quadTo(34,28,30.5f,28);rear.lineTo(28,28);
                canvas.drawPath(rear,pen);
                canvas.restore();
            }
        };
        icon.setContentDescription(MobileLocale.text("Copiar mensaje completo"));
        icon.setTooltipText(MobileLocale.text("Copiar"));
        icon.setOnClickListener(v->copy.accept(messageBody(row)));
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(size,size);
        params.gravity=mine?Gravity.END:Gravity.START;
        feed.addView(icon,params);
    }
    private Dialog selectionDialog;
    private void bindSelection(View node,View.OnLongClickListener listener){
        if(node instanceof Button)return;
        if(node instanceof TextView)node.setOnLongClickListener(listener);
        else if(node instanceof ViewGroup){
            ViewGroup group=(ViewGroup)node;
            for(int i=0;i<group.getChildCount();i++)bindSelection(group.getChildAt(i),listener);
        }
    }
    static void collectVisible(View node,StringBuilder out,View pressed,int[] range){
        if(node.getVisibility()!=View.VISIBLE||node instanceof Button)return;
        if(node instanceof TextView){
            String value=((TextView)node).getText().toString();
            if(value.isEmpty())return;
            if(out.length()>0)out.append(node.getParent() instanceof TableRow?"\t":"\n");
            int start=out.length();
            out.append(value);
            if(node==pressed){range[0]=start;range[1]=out.length();}
        }else if(node instanceof ViewGroup){
            ViewGroup group=(ViewGroup)node;
            for(int i=0;i<group.getChildCount();i++)collectVisible(group.getChildAt(i),out,pressed,range);
            if(node instanceof TableRow)out.append('\n');
        }
    }
    static void extendSelection(TextView body,boolean up){
        android.text.Layout layout=body.getLayout();
        if(layout==null)return;
        int start=Math.max(0,Math.min(body.getSelectionStart(),body.getSelectionEnd()));
        int end=Math.max(start,Math.max(body.getSelectionStart(),body.getSelectionEnd()));
        if(up)start=layout.getLineStart(Math.max(0,layout.getLineForOffset(start)-1));
        else end=layout.getLineEnd(Math.min(layout.getLineCount()-1,layout.getLineForOffset(Math.max(0,end-1))+1));
        android.text.Selection.setSelection((android.text.Spannable)body.getText(),up?end:start,up?start:end);
        body.bringPointIntoView(up?start:end);
    }
    private void selectResponse(int first,int end,View pressed){
        if(selectionDialog!=null||end>feed.getChildCount())return;
        StringBuilder value=new StringBuilder();
        int[] range={0,0};
        for(int j=first;j<end;j++)collectVisible(feed.getChildAt(j),value,pressed,range);
        if(value.length()==0)return;
        Dialog dialog=new Dialog(this,android.R.style.Theme_Material_Light_NoActionBar);
        selectionDialog=dialog;
        dialog.setOnDismissListener(d->selectionDialog=null);
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout column=new LinearLayout(this);column.setOrientation(LinearLayout.VERTICAL);
        column.setBackgroundColor(PAPER);column.setPadding(dp(16),dp(14),dp(16),dp(14));
        column.setOnApplyWindowInsetsListener((view,insets)->{
            android.graphics.Insets safe=insets.getSystemWindowInsets();
            view.setPadding(dp(16)+safe.left,dp(14)+safe.top,dp(16)+safe.right,dp(14)+safe.bottom);
            return insets;
        });
        LinearLayout header=new LinearLayout(this);header.setGravity(Gravity.CENTER_VERTICAL);
        header.addView(label(MobileLocale.text("Seleccionar texto"),18,INK,true),new LinearLayout.LayoutParams(0,-2,1));
        Button close=button("×",false);close.setContentDescription(MobileLocale.text("Cerrar"));
        close.setOnClickListener(v->dialog.dismiss());header.addView(close,dp(48),dp(48));column.addView(header);
        TextView body=new TextView(this);
        body.setTextSize(17);body.setTextColor(INK);body.setTextIsSelectable(true);
        body.setLineSpacing(dp(5),1);body.setVerticalScrollBarEnabled(true);body.setPadding(0,dp(14),0,dp(14));
        body.setText(value.toString(),TextView.BufferType.SPANNABLE);
        column.addView(body,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout actions=new LinearLayout(this);
        for(boolean up:new boolean[]{true,false}){
            Button arrow=button(up?"↑":"↓",false);
            arrow.setContentDescription(MobileLocale.text(up?"Ampliar hacia arriba":"Ampliar hacia abajo"));
            arrow.setOnClickListener(v->extendSelection(body,up));actions.addView(arrow,dp(48),dp(48));
        }
        Button all=button(MobileLocale.text("Todo"),false);
        all.setOnClickListener(v->android.text.Selection.selectAll((android.text.Spannable)body.getText()));
        actions.addView(all,new LinearLayout.LayoutParams(0,-2,1));
        Button copy=button(MobileLocale.text("Copiar"),true);
        copy.setOnClickListener(v->{
            int a=body.getSelectionStart(),b=body.getSelectionEnd();
            if(a<0||b<0||a==b){feedback("Seleccionar texto");return;}
            copyPublic(value.substring(Math.min(a,b),Math.max(a,b)));
            dialog.dismiss();
        });
        actions.addView(copy,new LinearLayout.LayoutParams(0,-2,1));
        column.addView(actions);dialog.setContentView(column);dialog.show();
        body.post(()->{
            body.requestFocus();
            android.text.Selection.setSelection((android.text.Spannable)body.getText(),range[0],range[1]>0?range[1]:value.length());
            body.bringPointIntoView(range[0]);
        });
    }
    private void copyPublic(String value){
        if(value.isEmpty()){feedback("Sin texto para copiar");return;}
        if(value.length()<=300000)try{
            android.content.ClipData clip=android.content.ClipData.newPlainText("PHOENIX",value);
            PersistableBundle flags=new PersistableBundle();
            flags.putBoolean("android.content.extra.IS_SENSITIVE",true);
            clip.getDescription().setExtras(flags);
            ((android.content.ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(clip);
            feedback("Texto copiado");return;
        }catch(RuntimeException ignored){}
        new AlertDialog.Builder(this).setMessage(MobileLocale.text("El texto supera el portapapeles. ¿Guardar completo como archivo?"))
            .setNegativeButton(android.R.string.cancel,null).setPositiveButton(android.R.string.ok,(d,w)->{
                exportText=value;
                android.content.Intent save=new android.content.Intent(android.content.Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(android.content.Intent.CATEGORY_OPENABLE).setType("text/plain")
                    .putExtra(android.content.Intent.EXTRA_TITLE,"PHOENIX.txt");
                try{startActivityForResult(save,EXPORT_CHAT);}catch(RuntimeException unavailable){exportText=null;feedback("No se pudo guardar");}
            }).show();
    }
    private void copyChat(){
        if(copying)return;
        final int generation=epoch;
        final String binding=prefs.getString("target","");
        copying=true;
        feedback("Preparando conversación…");
        attachmentWorker.execute(()->{
            try{
                java.util.ArrayDeque<String> pages=new java.util.ArrayDeque<>();
                long before=0;
                do{
                    if(!active||generation!=epoch||!binding.equals(prefs.getString("target","")))throw new IllegalStateException();
                    JSONObject response=channel.request(new JSONObject().put("kind","session.read").put("copyBefore",before));
                    JSONArray page=response.getJSONArray("copyPage");
                    long next=response.getLong("copyBefore");
                    if(next<0||(next>0&&(page.length()==0||(before>0&&next>=before))))throw new IllegalStateException();
                    StringBuilder section=new StringBuilder();
                    for(int i=0;i<page.length();i++){
                        JSONObject row=page.getJSONObject(i);
                        String body=messageBody(row);
                        if(body.isEmpty())continue;
                        section.append("user".equals(row.optString("role"))?MobileLocale.text("Tú"):"PHOENIX").append("\n").append(body).append("\n\n");
                    }
                    pages.addFirst(section.toString());
                    before=next;
                }while(before>0);
                String full=String.join("",pages);
                ui.post(()->{if(active&&generation==epoch&&binding.equals(prefs.getString("target","")))copyPublic(full);});
            }catch(Exception failure){ui.post(()->{if(active&&generation==epoch)feedback("No se pudo copiar todo. Comprueba la conexión y actualiza Desktop.");});}
            finally{ui.post(()->copying=false);}
        });
    }
    private void notice(String s) { status.setText(s); }
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setStatusBarColor(PAPER);
        getWindow().setNavigationBarColor(PAPER);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        prefs = getSharedPreferences("private",MODE_PRIVATE);
        // Retire only the previous Supertonic pack; keep credentials and all other preferences.
        prefs.edit().remove("localVoice").apply();
        if(LegacyVoiceCleanup.present(getNoBackupFilesDir())) {
            new Thread(()->{
                boolean removed=LegacyVoiceCleanup.retire(getNoBackupFilesDir());
                ui.post(()->{if(active)notice(removed?MobileLocale.text("Supertonic retirado del dispositivo"):MobileLocale.text("No se pudo retirar todo el paquete anterior"));});
            },"legacy-voice-cleanup").start();
        }
        EmbeddedTailnet.initialize(this);
        channel = Channel.shared(prefs);
        updatePrefs=getSharedPreferences("updates",MODE_PRIVATE);updater=new AndroidUpdater(this);
        show();
    }
    private String renderedLocale;
    private void show() {
        renderedLocale=MobileLocale.language();
        if(finix!=null){finix.destroy();finix=null;}
        if(capture!=null)capture.cancel();
        progressCard=null;progressExpanded=false;voiceAvailable=false;voice=null;call=null;
        epoch++;visibleWebsiteReceipts.clear();typingAvailable=false;lastTypingPulse=-1;
        navigationAvailable=false;navigationBusy=false;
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
        status = label(linked ? MobileLocale.text("Conectando con tu PC…") : MobileLocale.text("Conexión privada"),12,GRAY,false);
        status.setPadding(0,dp(2),0,dp(3));
        title.addView(status);
        header.addView(title,new LinearLayout.LayoutParams(0,-2,1));
        Button options = button("···",false);
        options.setContentDescription(MobileLocale.text("Opciones de conexión"));
        options.setTextSize(22); options.setMinWidth(dp(46)); options.setPadding(dp(10),0,dp(10),0);
        if (linked) {
            Button conversations=button("☰",false);conversations.setContentDescription(MobileLocale.text("Conversaciones"));conversations.setTextSize(19);
            conversations.setOnClickListener(v->showConversations());header.addView(conversations,new LinearLayout.LayoutParams(dp(42),dp(48)));
            call=new MobileIconButton(this,MobileIconButton.Glyph.CALL,FIRE);
            call.setBackground(panel(0xfff4e8df,24));
            call.setContentDescription(MobileLocale.text("Iniciar llamada de voz"));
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
        submit = button(linked ? MobileLocale.text("Enviar") : MobileLocale.text("Revisar invitación"),true);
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
            TextView headline=label(MobileLocale.text("Tu PC, en tu bolsillo"),30,INK,true);
            headline.setLetterSpacing(-0.035f);headline.setPadding(0,dp(22),0,dp(2));box.addView(headline);
            TextView intro=label(MobileLocale.text("Abre Conectar móvil en PHOENIX Desktop. Escanea el QR de vinculación y compara la huella en ambos dispositivos."),15,GRAY,false);
            intro.setLineSpacing(dp(3),1);intro.setPadding(0,dp(6),0,dp(18));box.addView(intro);
            field.setHint(MobileLocale.text("Invitación privada"));
            field.setInputType(0x81);
            Button privateNetwork=button(MobileLocale.text("Configurar conexión privada integrada"),false);
            privateNetwork.setOnClickListener(v->privateNetworkSettings());box.addView(privateNetwork);
            Button liveQr = button(MobileLocale.text("Escanear QR"),true);
            liveQr.setOnClickListener(v -> scanQrCamera());box.addView(liveQr);
            Button qr = button(MobileLocale.text("Elegir QR de la galería"),false);
            qr.setOnClickListener(v -> startActivityForResult(new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT)
                .setType("image/*").addCategory(android.content.Intent.CATEGORY_OPENABLE).putExtra(android.content.Intent.EXTRA_LOCAL_ONLY,true),17));
            LinearLayout.LayoutParams qrParams=new LinearLayout.LayoutParams(-1,-2);
            qrParams.topMargin=dp(10);box.addView(qr,qrParams);
            Button toggle=button(MobileLocale.text("Usar código manual  ＋"),false);toggle.setBackgroundColor(Color.TRANSPARENT);
            box.addView(toggle);
            LinearLayout manual=new LinearLayout(this);manual.setOrientation(LinearLayout.VERTICAL);
            manual.setVisibility(View.GONE);box.addView(manual);
            manual.addView(field);
            manual.addView(label(MobileLocale.text("La invitación caduca en 60 segundos."),13,GRAY,false));
            manual.addView(submit);
            toggle.setOnClickListener(v->{
                boolean expand=manual.getVisibility()!=View.VISIBLE;
                manual.setVisibility(expand?View.VISIBLE:View.GONE);
                toggle.setText(expand?MobileLocale.text("Ocultar código manual  −"):MobileLocale.text("Usar código manual  ＋"));
                if(expand)scroll.post(()->scroll.fullScroll(View.FOCUS_DOWN));
            });
            Button release=button(MobileLocale.text("Actualizaciones"),false);release.setBackgroundColor(Color.TRANSPARENT);
            release.setOnClickListener(v->updateSettings());box.addView(release);
            TextView credits = label(MobileLocale.text("Lector QR · ZXing · Licencia Apache 2.0"),12,GRAY,false);
            credits.setGravity(Gravity.CENTER);credits.setOnClickListener(v -> {
                try (java.io.InputStream in = getAssets().open("ZXing.txt");
                     java.util.Scanner sc = new java.util.Scanner(in,"UTF-8")) {
                    sc.useDelimiter("\\A");
                    new AlertDialog.Builder(this).setTitle("ZXing").setMessage(sc.next()).setPositiveButton(MobileLocale.text("Cerrar"),null).show();
                } catch (Exception e) { notice(MobileLocale.text("No pude abrir la licencia.")); }
            });
            box.addView(credits);
            scroll.addView(box); root.addView(scroll);
            submit.setOnClickListener(v -> review());
        } else {
            field.addTextChangedListener(new android.text.TextWatcher(){
                @Override public void beforeTextChanged(CharSequence s,int start,int count,int after){}
                @Override public void onTextChanged(CharSequence s,int start,int before,int count){
                    if(count>0||before>0)sendTypingPulse();
                }
                @Override public void afterTextChanged(android.text.Editable s){}
            });
            LinearLayout actions = new LinearLayout(this);
            stop = button(MobileLocale.text("Detener tarea"),false); Button forget = button(MobileLocale.text("Desvincular"),false);
            actions.setGravity(Gravity.END);
            actions.addView(stop); root.addView(actions);
            stop.setVisibility(View.GONE);
            options.setOnClickListener(v -> {
                PopupMenu menu=new PopupMenu(this,options);
                menu.getMenu().add(MobileLocale.text("Copiar conversación completa")).setOnMenuItemClickListener(item->{copyChat();return true;});
                menu.getMenu().add(screenCaptureAllowed?MobileLocale.text("Proteger capturas"):MobileLocale.text("Permitir capturas")).setOnMenuItemClickListener(item->{toggleScreenCapture();return true;});
                menu.getMenu().add(MobileLocale.text("Interrumpir con voz · experimental")).setCheckable(true)
                    .setChecked(prefs.getBoolean("duplex",false)).setOnMenuItemClickListener(item->{
                        if(!item.isChecked())new AlertDialog.Builder(this).setTitle(MobileLocale.text("Interrumpir con voz"))
                            .setMessage(MobileLocale.text("Durante una llamada visible el micrófono podrá seguir escuchando mientras habla Finix. Requiere filtros de eco y ruido. Si el teléfono no los admite, usa el botón para interrumpir."))
                            .setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Activar"),(d,w)->prefs.edit().putBoolean("duplex",true).apply()).show();
                        else prefs.edit().putBoolean("duplex",false).apply();
                        return true;
                    });
                menu.getMenu().add(MobileLocale.text("Equipo · Dot de ChatGPT")).setOnMenuItemClickListener(item->{
                    if(callActive||callConnecting||capture!=null)notice(MobileLocale.text("Termina la llamada o la nota antes de abrir Dot."));
                    else DotPanel.show(this,prefs,field);
                    return true;
                });
                if(!LocalNoticeService.enabled(prefs))menu.getMenu().add(ReplyWatch.enabled(prefs)?MobileLocale.text("Cancelar aviso de respuesta"):MobileLocale.text("Avisarme de la próxima respuesta")).setOnMenuItemClickListener(item->{
                    if(ReplyWatch.enabled(prefs)){ReplyWatch.cancel(this);notice(MobileLocale.text("Aviso desactivado"));return true;}
                    if(!authorized){notice(MobileLocale.text("Conecta con Desktop antes de activar avisos."));return true;}
                    new AlertDialog.Builder(this).setTitle(MobileLocale.text("Aviso privado de Finix"))
                        .setMessage(MobileLocale.text("Durante las próximas 12 horas se comprobará periódicamente este chat en segundo plano. Recibirás un solo aviso sin contenido. Android puede retrasarlo."))
                        .setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Activar"),(d,w)->{
                            if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED)
                                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},75);
                            else armWatch();
                        }).show();return true;
                });
                menu.getMenu().add(LocalNoticeService.enabled(prefs)?MobileLocale.text("Notificaciones privadas · activas"):MobileLocale.text("Activar notificaciones privadas"))
                    .setOnMenuItemClickListener(item->{nativeNoticeSettings();return true;});
                menu.getMenu().add(MobileLocale.text("Conexión privada integrada")).setOnMenuItemClickListener(item->{privateNetworkSettings();return true;});
                menu.getMenu().add(MobileLocale.text("Acciones del teléfono")).setOnMenuItemClickListener(item->{phoneActions();return true;});
                menu.getMenu().add(MobileLocale.text("Actualizaciones")).setOnMenuItemClickListener(item->{updateSettings();return true;});
                menu.getMenu().add(MobileLocale.text("Desvincular dispositivo")).setOnMenuItemClickListener(item -> { forget.performClick(); return true; });
                menu.show();
            });
            scroll = new ScrollView(this);
            feed = new LinearLayout(this); feed.setOrientation(LinearLayout.VERTICAL);
            chatTimeline=new LinearLayout(this);chatTimeline.setOrientation(LinearLayout.VERTICAL);chatTimeline.addView(feed,new LinearLayout.LayoutParams(-1,-2));
            LinearLayout.LayoutParams pp=new LinearLayout.LayoutParams(-2,-2);pp.setMargins(0,dp(8),0,dp(8));
            scroll.addView(chatTimeline); root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));root.addView(progressCard,pp);
            latest=button(MobileLocale.text("↓ Ir al último mensaje"),false);latest.setVisibility(View.GONE);latest.setOnClickListener(v->{followTail=true;moveToTail();});root.addView(latest);
            scroll.setOnScrollChangeListener((v,x,y,ox,oy)->{if(renderingFeed)return;followTail=chatTimeline.getHeight()-scroll.getHeight()-y<=dp(36);latest.setVisibility(followTail?View.GONE:View.VISIBLE);});
            field.setHint(MobileLocale.text("Escribe a PHOENIX…"));
            access(false, false);
            LinearLayout composer=new LinearLayout(this);
            composer.setGravity(Gravity.BOTTOM);
            composer.setPadding(dp(8),dp(6),dp(6),dp(6));
            GradientDrawable shell=panel(Color.WHITE,30); shell.setStroke(dp(1),0xffded7cd);
            composer.setBackground(shell);composer.setElevation(dp(3));
            field.setPadding(dp(10),dp(10),dp(5),dp(10));
            Button add=button("＋",false);add.setContentDescription(MobileLocale.text("Agregar al chat"));
            add.setPadding(0,0,0,0);add.setTextSize(23);add.setBackgroundColor(Color.TRANSPARENT);
            add.setOnClickListener(v->composerMenu(add));composer.addView(add,new LinearLayout.LayoutParams(dp(44),dp(48)));
            composer.addView(field,new LinearLayout.LayoutParams(0,-2,1));
            voice=new MobileIconButton(this,MobileIconButton.Glyph.MICROPHONE,FIRE); voice.setBackground(panel(0xfff4e8df,24)); voice.setContentDescription(MobileLocale.text("Grabar nota de voz"));
            voice.setVisibility(View.VISIBLE); voice.setEnabled(false); voice.setOnClickListener(v -> toggleVoice());
            composer.addView(voice,new LinearLayout.LayoutParams(dp(48),dp(48)));
            submit=new MobileIconButton(this,MobileIconButton.Glyph.SEND,Color.WHITE);
            submit.setBackground(panel(FIRE,24)); submit.setContentDescription(MobileLocale.text("Enviar mensaje"));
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
            forget.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle(MobileLocale.text("¿Eliminar la clave de este teléfono?"))
                .setMessage(MobileLocale.text("Revoca también el dispositivo en Desktop.")).setNegativeButton(MobileLocale.text("Cancelar"),null)
                .setPositiveButton(MobileLocale.text("Desvincular"),(dialog,i) -> {
                    ReplyWatch.cancel(this);NativeNoticeWatch.cancel(this);LocalNoticeService.cancel(this);pendingNativeNoticeGrant=false;
                    endCall();if(capture!=null)capture.cancel();
                    epoch++;
                    worker.execute(() -> {
                        try { channel.forget(); ui.post(this::show); }
                        catch (Exception e) { ui.post(() -> notice(MobileLocale.text("No se pudo borrar la clave."))); }
                    });
                }).show());
        }
        setContentView(root);
        if (active) refresh();
    }
    @Override protected void onActivityResult(int request, int result, android.content.Intent data) {
        super.onActivityResult(request,result,data);
        if(request==EXPORT_CHAT){
            final String value=exportText;exportText=null;
            if(result==RESULT_OK&&value!=null&&data!=null&&data.getData()!=null){
                android.net.Uri uri=data.getData();
                attachmentWorker.execute(()->{
                    try(java.io.OutputStream stream=getContentResolver().openOutputStream(uri,"wt")){
                        stream.write(value.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    }catch(Exception error){ui.post(()->feedback("No se pudo guardar"));return;}
                    ui.post(()->feedback("Archivo guardado"));
                });
            }
            return;
        }
        if(request==PhoneTools.PHOTO||request==PhoneTools.DOCUMENT){
            if(result!=RESULT_OK||data==null||data.getData()==null||!prefs.contains("target"))return;
            android.net.Uri selected=data.getData();
            if(!"content".equals(selected.getScheme())||"ai.phoenix.mobile.update".equals(selected.getAuthority()))return;
            if(request==PhoneTools.DOCUMENT){
                try{PhoneTools.inspect(this,selected);}catch(RuntimeException error){notice(MobileLocale.text("No hay visor compatible para este archivo."));}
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
            } catch (Exception e) { ui.post(() -> notice(MobileLocale.text("No pude leer ese QR. Prueba con la imagen original."))); }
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
            new AlertDialog.Builder(this).setTitle(MobileLocale.text("Confirma tu PC"))
                .setMessage(target.getString("address")+MobileLocale.text("\n\nHuella SHA-256\n")+target.getString("pin"))
                .setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Vincular"),(dialog,i) -> {
                    submit.setEnabled(false);
                    worker.execute(() -> {
                        try { channel.pair(target); ui.post(this::show); }
                        catch (Exception e) { ui.post(() -> { submit.setEnabled(true); notice(Channel.pairingError(e)); }); }
                    });
                }).show();
        } catch (Exception e) { notice(MobileLocale.text("Revisa la invitación de Desktop.")); }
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
        if(labels.length()<=2&&!bars){table.setShrinkAllColumns(true);table.setStretchAllColumns(true);card.addView(table,-1,-2);}
        else{pane.addView(table);card.addView(pane);}
        for(String key:new String[]{"caption","source","note"}){
            final String value=figure.optString(key,"");
            if(!value.isEmpty())card.addView(label((key.equals("source")?MobileLocale.text("Fuente: "):key.equals("note")?MobileLocale.text("Nota: "):"")+value,12,GRAY,false));
        }
        feed.addView(card);
    }
    private void access(boolean allowed, boolean running) {
        authorized = allowed;
        submit.setEnabled(allowed && !sending&&!navigationBusy);
        stop.setEnabled(allowed && running&&!navigationBusy); stop.setVisibility(allowed && running ? View.VISIBLE : View.GONE);
        field.setEnabled(callActive||capture == null);
        if(voice!=null){boolean ready=allowed&&(voiceAvailable||callActive);voice.setVisibility(callActive?View.GONE:View.VISIBLE);voice.setEnabled(ready);voice.setAlpha(ready?1f:0.45f);voice.setContentDescription(ready?MobileLocale.text("Grabar nota de voz"):MobileLocale.text("Nota de voz no disponible: revisa los permisos y el motor local en Desktop"));}
        if(call!=null){boolean ready=allowed&&(callAvailable||callActive);call.setVisibility(callActive?View.GONE:View.VISIBLE);call.setEnabled(ready);call.setAlpha(ready?1f:0.45f);call.setContentDescription(ready?MobileLocale.text("Iniciar llamada de voz"):MobileLocale.text("Llamada no disponible: revisa los permisos y el motor local en Desktop"));}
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
        if(authorized)notice(ReplyWatch.arm(this,visibleSeq)?MobileLocale.text("Aviso activado"):MobileLocale.text("Revisa los permisos de notificaciones."));
    }
    private boolean armingNativeNotice,pendingNativeNoticeGrant,pendingNoticePreview=true;
    private void nativeNoticeSettings(){
        if(LocalNoticeService.enabled(prefs)){
            long checked=LocalNoticeService.lastContact(prefs);
            String time=checked>0?java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.DEFAULT,java.text.DateFormat.SHORT,new java.util.Locale("es","DO")).format(new java.util.Date(checked)):MobileLocale.text("Sin contacto");
            LinearLayout content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(dp(24),dp(12),dp(24),dp(12));
            String linkState=LocalNoticeService.awaitingAuthorization()?MobileLocale.text("Acceso no confirmado. Se reintentará sin borrar tu vínculo.")
                :LocalNoticeService.running()?MobileLocale.text("Servicio de avisos activo."):MobileLocale.text("Android puede estar aplazando la conexión.");
            content.addView(label(MobileLocale.text("Último contacto: ")+time+"\n"+linkState+MobileLocale.text(" Las notificaciones usan tu vínculo privado, sin Firebase. Android puede retrasarlas en reposo."),14,GRAY,false));
            Switch preview=new Switch(this);preview.setText(MobileLocale.text("Mostrar texto del mensaje al desbloquear"));preview.setChecked(LocalNoticeService.previews(prefs));
            preview.setOnCheckedChangeListener((v,checkedPreview)->LocalNoticeService.setPreview(this,checkedPreview));content.addView(preview);
            new AlertDialog.Builder(this).setTitle(MobileLocale.text("Notificaciones privadas de Finix")).setView(content)
                .setNegativeButton(MobileLocale.text("Cerrar"),null).setNeutralButton(MobileLocale.text("Reanudar"),(d,w)->{LocalNoticeService.ensureScheduled(this);LocalNoticeService.start(this);})
                .setPositiveButton(MobileLocale.text("Desactivar"),(d,w)->{LocalNoticeService.cancel(this);notice(MobileLocale.text("Notificaciones desactivadas"));}).show();return;
        }
        if(!authorized||callActive||callConnecting||armingNativeNotice){notice(MobileLocale.text("Conecta con Desktop y termina la llamada antes de activar las notificaciones."));return;}
        LinearLayout content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(dp(24),dp(12),dp(24),dp(12));
        content.addView(label(MobileLocale.text("Recibe respuestas, entregas y avisos de Finix por tu conexión privada al PC, sin Firebase ni servicios externos de notificaciones. Android mostrará una conexión activa que puedes detener. En reposo puede retrasar avisos. No se reenviarán mensajes anteriores."),14,GRAY,false));
        Switch preview=new Switch(this);preview.setText(MobileLocale.text("Mostrar texto del mensaje al desbloquear"));preview.setChecked(true);content.addView(preview);
        AlertDialog.Builder dialog=new AlertDialog.Builder(this).setTitle(MobileLocale.text("Notificaciones privadas de Finix")).setView(content)
            .setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Activar"),(d,w)->{
                pendingNoticePreview=preview.isChecked();
                if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},76);
                else armNativeNotice();
            });
        if(NativeNoticeWatch.enabled(prefs))dialog.setNeutralButton(MobileLocale.text("Desactivar avisos anteriores"),(d,w)->NativeNoticeWatch.cancel(this));
        dialog.show();
    }
    private void resumeNativeNoticePermission(){
        if(!pendingNativeNoticeGrant||!active||!authorized||callActive||callConnecting||armingNativeNotice)return;
        pendingNativeNoticeGrant=false;armNativeNotice();
    }
    private void armNativeNotice(){
        if(!authorized||armingNativeNotice||callActive||callConnecting)return;
        armingNativeNotice=true;int current=epoch;boolean preview=pendingNoticePreview;
        worker.execute(()->{
            boolean armed=LocalNoticeService.arm(this,preview);
            ui.post(()->{
                armingNativeNotice=false;
                if(current!=epoch||!active)return;
                boolean started=armed&&LocalNoticeService.start(this);
                notice(started?MobileLocale.text("Notificaciones privadas activadas"):armed?MobileLocale.text("Avisos activados; Android decidirá cuándo comprobarlos."):MobileLocale.text("No pude activar los avisos. Verifica permisos, conexión y versión de Desktop."));
            });
        });
    }
    private void pickPhoto(){
        if(!authorized||!photoAvailable){
            new AlertDialog.Builder(this).setTitle(MobileLocale.text("Imagen local no disponible"))
                .setMessage(MobileLocale.text("Necesitas un Host con imágenes móviles, un modelo local y una vinculación que incluya ese permiso."))
                .setPositiveButton(MobileLocale.text("Cerrar"),null).show();return;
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
                    EditText prompt=new EditText(this);prompt.setHint(MobileLocale.text("¿Qué quieres comprobar?"));
                    prompt.setText(field.getText().length()>0?field.getText():MobileLocale.text("Describe esta imagen."));
                    prompt.setMaxLines(4);panel.addView(prompt);
                    AlertDialog review=new AlertDialog.Builder(this).setTitle(MobileLocale.text("Compartir con Bestia"))
                        .setMessage(MobileLocale.text("Se enviará esta copia reducida sin metadatos y tu pregunta al chat vinculado."))
                        .setView(panel).setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Enviar"),null).create();
                    review.setOnDismissListener(d->java.util.Arrays.fill(jpeg,(byte)0));review.show();
                    review.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
                        String question=prompt.getText().toString().trim();
                        if(question.isEmpty()||question.length()>500){prompt.setError(MobileLocale.text("Escribe entre 1 y 500 caracteres"));return;}
                        if(!active||epoch!=current||!authorized||!photoAvailable||sending)return;
                        String payload=java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(jpeg);
                        review.dismiss();sendAction("chat.photo",question,payload);
                    });
                });
            }catch(Exception error){ui.post(()->{if(current==epoch)notice(MobileLocale.text("No pude preparar la imagen. Elige una foto estática más pequeña."));});}
        });
    }
    private boolean canOpenComposerAction(){
        if(!active||callActive||callConnecting||capture!=null){notice(MobileLocale.text("Termina la llamada o la nota antes de salir."));return false;}
        return true;
    }
    private void composerMenu(View anchor){
        PopupMenu menu=new PopupMenu(this,anchor);
        menu.getMenu().add(MobileLocale.text("Dot de ChatGPT")).setOnMenuItemClickListener(item->{
            if(canOpenComposerAction())DotPanel.show(this,prefs,field);return true;
        });
        menu.getMenu().add(MobileLocale.text("Agregar imagen o captura")).setOnMenuItemClickListener(item->{
            if(canOpenComposerAction())pickPhoto();return true;
        });
        menu.getMenu().add(MobileLocale.text("Explorar archivos locales")).setOnMenuItemClickListener(item->{
            if(canOpenComposerAction())PhoneTools.pick(this,PhoneTools.DOCUMENT);return true;
        });
        menu.show();
    }
    private void phoneActions(){
        String[] actions={MobileLocale.text("Compartir borrador…"),MobileLocale.text("Permisos de PHOENIX"),MobileLocale.text("Diagnóstico del teléfono"),MobileLocale.text("Actualización firmada"),
            MobileLocale.text("Enviar imagen o captura a Bestia…"),MobileLocale.text("Explorar archivos locales…"),MobileLocale.text("Preparar WhatsApp…"),MobileLocale.text("Crear evento de calendario…"),
            MobileLocale.text("Administrar aplicaciones"),MobileLocale.text("Configurar notificaciones")};
        new AlertDialog.Builder(this).setTitle(MobileLocale.text("En este teléfono")).setItems(actions,(dialog,index)->{
            if(!active||callActive||callConnecting||capture!=null){notice(MobileLocale.text("Termina la llamada o la nota antes de salir."));return;}
            try{
                switch(index){
                    case 0:
                        String draft=field.getText().toString().trim();
                        if(draft.isEmpty()){notice(MobileLocale.text("Escribe primero el borrador en el chat."));return;}
                        new AlertDialog.Builder(this).setTitle(MobileLocale.text("Revisa el texto antes de compartir")).setMessage(draft)
                            .setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Elegir app"),(d,w)->{
                                if(!active||callActive||!draft.equals(field.getText().toString().trim()))return;
                                android.content.Intent send=new android.content.Intent(android.content.Intent.ACTION_SEND)
                                    .setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT,draft);
                                try{startActivity(android.content.Intent.createChooser(send,MobileLocale.text("Elige la app y el destinatario")));}
                                catch(android.content.ActivityNotFoundException ex){notice(MobileLocale.text("No hay aplicaciones compatibles."));}
                            }).show();
                        break;
                    case 1:startActivity(new android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        android.net.Uri.parse("package:"+getPackageName())));break;
                    case 2:
                        new AlertDialog.Builder(this).setTitle(MobileLocale.text("Diagnóstico local"))
                            .setMessage(PhoneTools.diagnostics(this))
                            .setPositiveButton(MobileLocale.text("Cerrar"),null).show();break;
                    case 3:checkUpdate(true);break;
                    case 4:pickPhoto();break;
                    case 5:PhoneTools.pick(this,PhoneTools.DOCUMENT);break;
                    case 6:case 7:PhoneTools.draft(this,field.getText().toString().trim(),index==6);break;
                    case 8:startActivity(new android.content.Intent(android.provider.Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS));break;
                    case 9:startActivity(new android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,getPackageName()));break;
                }
            }catch(RuntimeException unavailable){notice(MobileLocale.text("Esta acción no está disponible en tu teléfono."));}
        }).show();
    }

    private void privateNetworkSettings(){
        if(callActive||callConnecting||capture!=null){notice(MobileLocale.text("Termina la llamada o nota antes de cambiar la conexión."));return;}
        EmbeddedTailnet engine=EmbeddedTailnet.initialize(this);
        LinearLayout details=new LinearLayout(this);details.setOrientation(LinearLayout.VERTICAL);
        details.setPadding(dp(24),dp(6),dp(24),dp(12));
        TextView statusChip=label(engine.enabled()?MobileLocale.text("MOTOR INTEGRADO · COMPROBAR ESTADO"):MobileLocale.text("MOTOR INTEGRADO · SIN ACTIVAR"),11,FIRE,true);
        statusChip.setBackground(panel(0xffffe8d8,10));statusChip.setPadding(dp(10),dp(10),dp(10),dp(10));details.addView(statusChip);
        TextView summary=label(MobileLocale.text("Conecta de forma privada con tu PC, incluso fuera de casa. Tailscale ya viene dentro de PHOENIX."),15,INK,false);
        summary.setPadding(0,dp(18),0,dp(12));summary.setLineSpacing(dp(3),1);details.addView(summary);
        for(String step:new String[]{MobileLocale.text("1. Activa la conexión integrada en Desktop y en el móvil."),
                MobileLocale.text("2. Inicia sesión con la misma cuenta en el navegador oficial."),
                MobileLocale.text("3. PHOENIX verifica el nuevo enlace sin borrar tu vínculo actual.")}){
            TextView line=label(step,14,GRAY,false);line.setPadding(0,dp(7),0,dp(7));details.addView(line);
        }
        TextView note=label(MobileLocale.text("No necesitas descargar otra app ni configurar una VPN general."),13,FIRE,true);
        note.setPadding(0,dp(15),0,dp(4));details.addView(note);
        AlertDialog.Builder dialog=new AlertDialog.Builder(this).setTitle(MobileLocale.text("Conexión privada integrada")).setView(details)
            .setNegativeButton(MobileLocale.text("Cerrar"),null)
            .setPositiveButton(engine.enabled()?MobileLocale.text("Comprobar / continuar"):MobileLocale.text("Activar y configurar"),(d,w)->{
                notice(MobileLocale.text("Preparando conexión privada…"));
                worker.execute(()->{
                    try{
                        if(!engine.enabled())engine.enable();
                        JSONObject state=engine.status();
                        if(!"Running".equals(state.optString("State"))){
                            engine.beginLogin();
                            for(int i=0;i<12;i++){
                                state=engine.status();
                                if("Running".equals(state.optString("State"))||!state.optString("LoginURL","").isEmpty())break;
                                Thread.sleep(300);
                            }
                        }
                        final JSONObject snapshot=state;
                        ui.post(()->{
                            if(!active)return;
                            String login=snapshot.optString("LoginURL","");
                            if("Running".equals(snapshot.optString("State"))){notice(MobileLocale.text("Red privada activa. Conservamos tu vinculación."));if(prefs.contains("target"))refresh();}
                            else if(!login.isEmpty()){
                                try{startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,android.net.Uri.parse(login)));notice(MobileLocale.text("Completa la autenticación oficial y vuelve a PHOENIX."));}
                                catch(Exception e){notice(MobileLocale.text("No se pudo abrir el navegador oficial."));}
                            }else notice(MobileLocale.text("Pendiente de autorización. Vuelve a comprobar la conexión privada."));
                        });
                    }catch(Exception e){ui.post(()->{if(active)notice(MobileLocale.text("Conexión privada pendiente. Tu vínculo no se ha eliminado."));});}
                });
            });
        if(engine.enabled())dialog.setNeutralButton(MobileLocale.text("Desactivar"),(d,w)->new AlertDialog.Builder(this)
            .setTitle(MobileLocale.text("Desactivar conexión integrada")).setMessage(MobileLocale.text("El motor dejará de conectarse automáticamente. La identidad y vinculación guardadas se conservan."))
            .setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Desactivar"),(dd,ww)->worker.execute(()->{
                try{engine.disable();ui.post(()->{if(active){notice(MobileLocale.text("Conexión privada desactivada."));refresh();}});}
                catch(Exception e){ui.post(()->{if(active)notice(MobileLocale.text("No se pudo desactivar la conexión."));});}
            })).show());
        AlertDialog displayed=dialog.show();
        if(displayed.getWindow()!=null)displayed.getWindow().setBackgroundDrawable(panel(PAPER,24));
        displayed.getButton(android.content.DialogInterface.BUTTON_POSITIVE).setTextColor(FIRE);
        displayed.getButton(android.content.DialogInterface.BUTTON_NEGATIVE).setTextColor(GRAY);
        if(displayed.getButton(android.content.DialogInterface.BUTTON_NEUTRAL)!=null)displayed.getButton(android.content.DialogInterface.BUTTON_NEUTRAL).setTextColor(FIRE);
    }
    private boolean migrationInProgress;
    private boolean canSwitchConversation(){return active&&authorized&&!navigationBusy&&!sending&&!callActive&&!callConnecting&&!CallService.ownsPolling()&&capture==null&&!requestingMic&&!notePermissionPending&&!callPermissionPending&&!migrationInProgress;}
    private void showConversations(){showConversations(0);}
    private void showConversations(int offset){
        if(!authorized){notice(MobileLocale.text("Conecta con tu PC primero."));return;}
        if(!navigationAvailable){new AlertDialog.Builder(this).setTitle(MobileLocale.text("Conversaciones")).setMessage(MobileLocale.text("En PHOENIX Desktop, abre Conectar móvil y pulsa Permitir conversaciones en este dispositivo. No necesitas vincularlo otra vez.")).setPositiveButton(MobileLocale.text("Entendido"),null).show();return;}
        if(!canSwitchConversation()){notice(MobileLocale.text("Termina la llamada o el envío antes de cambiar de conversación."));return;}
        navigationBusy=true;final int current=epoch;
        worker.execute(()->{
            try{
                JSONObject result=channel.request(new JSONObject().put("kind","session.list").put("offset",offset));
                JSONArray sessions=result.getJSONArray("conversations");final int next=result.optInt("nextOffset",-1);
                ui.post(()->{
                    if(current!=epoch)return;navigationBusy=false;refresh();if(!active)return;
                    renderConversationPicker(sessions,offset,next);
                });
            }catch(Exception e){ui.post(()->{if(current==epoch){navigationBusy=false;notice(MobileLocale.text("No pude cargar las conversaciones. Comprueba los permisos y la conexión."));refresh();}});}
        });
    }
    private void renderConversationPicker(JSONArray sessions,int offset,int next){
        String activeSession="";
        try{activeSession=new JSONObject(prefs.getString("target","")).optString("session","");}catch(JSONException ignored){}
        LinearLayout sheet=new LinearLayout(this);sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setPadding(dp(22),dp(18),dp(22),dp(18));sheet.setBackground(panel(PAPER,28));
        AlertDialog dialog=new AlertDialog.Builder(this).setView(sheet).create();
        LinearLayout header=new LinearLayout(this);header.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout heading=new LinearLayout(this);heading.setOrientation(LinearLayout.VERTICAL);
        TextView title=label(MobileLocale.text("Conversaciones"),24,INK,true);title.setPadding(0,0,0,dp(2));heading.addView(title);
        TextView subtitle=label(MobileLocale.text("Tu espacio de trabajo"),13,GRAY,false);subtitle.setPadding(0,0,0,0);heading.addView(subtitle);
        header.addView(heading,new LinearLayout.LayoutParams(0,-2,1));
        Button close=button("×",false);close.setContentDescription(MobileLocale.text("Cerrar"));close.setTextSize(23);close.setPadding(0,0,0,0);
        close.setOnClickListener(v->dialog.dismiss());header.addView(close,new LinearLayout.LayoutParams(dp(44),dp(44)));sheet.addView(header);
        Button create=button(MobileLocale.text("＋ Nueva conversación"),true);create.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams createParams=new LinearLayout.LayoutParams(-1,dp(52));createParams.setMargins(0,dp(22),0,dp(14));
        create.setOnClickListener(v->{dialog.dismiss();requestConversationSelection(null);});sheet.addView(create,createParams);
        TextView recent=label(MobileLocale.text("Historial"),12,GRAY,true);recent.setLetterSpacing(.045f);sheet.addView(recent);
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(false);scroll.setClipToPadding(false);
        LinearLayout rows=new LinearLayout(this);rows.setOrientation(LinearLayout.VERTICAL);scroll.addView(rows);
        for(int i=0;i<sessions.length();i++){
            JSONObject row=sessions.optJSONObject(i);if(row==null)continue;
            String target=row.optString("id","");if(target.isEmpty())continue;
            boolean selected=activeSession.equals(target),running=row.optBoolean("running");
            String name=row.optString("title","").trim();if(name.isEmpty())name=MobileLocale.text("Conversación");
            String date=java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.SHORT,java.text.DateFormat.SHORT,java.util.Locale.forLanguageTag(MobileLocale.language())).format(new java.util.Date(row.optLong("updatedAt")));
            LinearLayout item=new LinearLayout(this);item.setOrientation(LinearLayout.HORIZONTAL);item.setGravity(Gravity.CENTER_VERTICAL);
            item.setPadding(dp(12),dp(11),dp(10),dp(11));GradientDrawable bg=panel(selected?0xffffeee4:Color.WHITE,16);
            bg.setStroke(dp(1),selected?0xffce7655:0xffe9e1d9);item.setBackground(new android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(0x18b33d1b),bg,null));
            TextView glyph=label(selected?"✓":"◯",16,selected?FIRE:GRAY,true);glyph.setGravity(Gravity.CENTER);glyph.setPadding(0,0,0,0);
            glyph.setBackground(panel(selected?0xfff9d7c6:0xfff6f1ec,12));item.addView(glyph,new LinearLayout.LayoutParams(dp(34),dp(34)));
            LinearLayout detail=new LinearLayout(this);detail.setOrientation(LinearLayout.VERTICAL);detail.setPadding(dp(12),0,dp(8),0);
            TextView nameView=label(name,15,INK,true);nameView.setMaxLines(2);nameView.setEllipsize(android.text.TextUtils.TruncateAt.END);nameView.setPadding(0,0,0,dp(3));detail.addView(nameView);
            TextView meta=label(date,11,GRAY,false);meta.setPadding(0,0,0,0);detail.addView(meta);
            if(running){TextView state=label(MobileLocale.text("● En curso"),11,0xff28784c,true);state.setPadding(0,dp(4),0,0);detail.addView(state);}
            item.addView(detail,new LinearLayout.LayoutParams(0,-2,1));
            TextView badge=label(selected?MobileLocale.text("Actual"):"›",selected?11:23,selected?FIRE:GRAY,selected);badge.setGravity(Gravity.CENTER);
            badge.setPadding(dp(7),dp(4),dp(7),dp(4));if(selected)badge.setBackground(panel(0xfff9d7c6,10));item.addView(badge);
            item.setClickable(true);item.setFocusable(true);item.setContentDescription(name+", "+date+(selected?", "+MobileLocale.text("Actual"):"")+(running?", "+MobileLocale.text("En curso"):""));
            item.setOnClickListener(v->{dialog.dismiss();if(!selected)requestConversationSelection(target);});
            LinearLayout.LayoutParams rowParams=new LinearLayout.LayoutParams(-1,-2);rowParams.setMargins(0,0,0,dp(8));rows.addView(item,rowParams);
        }
        if(sessions.length()==0){TextView empty=label(MobileLocale.text("Aún no hay conversaciones anteriores."),14,GRAY,false);empty.setGravity(Gravity.CENTER);empty.setPadding(dp(12),dp(30),dp(12),dp(30));rows.addView(empty);}
        if(next>offset){Button more=button(MobileLocale.text("Más conversaciones"),false);more.setOnClickListener(v->{dialog.dismiss();showConversations(next);});rows.addView(more,new LinearLayout.LayoutParams(-1,dp(48)));}
        if(offset>0){Button previous=button(MobileLocale.text("Conversaciones anteriores"),false);previous.setOnClickListener(v->{dialog.dismiss();showConversations(Math.max(0,offset-100));});rows.addView(previous,new LinearLayout.LayoutParams(-1,dp(48)));}
        int screen=getResources().getDisplayMetrics().heightPixels;
        sheet.addView(scroll,new LinearLayout.LayoutParams(-1,Math.min(dp(410),Math.max(dp(150),screen/2))));
        dialog.show();Window window=dialog.getWindow();if(window!=null){window.setBackgroundDrawableResource(android.R.color.transparent);window.setLayout(Math.min(getResources().getDisplayMetrics().widthPixels-dp(28),dp(520)),-2);if(!screenCaptureAllowed)window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);}
    }
    private void requestConversationSelection(String target){
        if(field!=null&&field.getText().length()>0){new AlertDialog.Builder(this).setTitle(MobileLocale.text("Hay texto sin enviar")).setMessage(MobileLocale.text("Envía o borra el borrador antes de abrir otra conversación.")).setPositiveButton(MobileLocale.text("Entendido"),null).show();return;}
        selectConversation(target);
    }
    private void selectConversation(String target){
        if(!canSwitchConversation()){notice(MobileLocale.text("Termina la llamada o el envío antes de cambiar de conversación."));return;}
        navigationBusy=true;ui.removeCallbacks(poll);final int current=epoch;
        submit.setEnabled(false);stop.setEnabled(false);if(call!=null)call.setEnabled(false);if(voice!=null)voice.setEnabled(false);
        worker.execute(()->{
            try{
                JSONObject command=new JSONObject().put("kind",target==null?"session.new":"session.open");if(target!=null)command.put("target",target);
                JSONObject receipt=channel.request(command);
                if(receipt.optBoolean("unchanged")){ui.post(()->{if(current==epoch){navigationBusy=false;refresh();}});return;}
                channel.replaceDeleted(receipt);
                ui.post(()->{if(current!=epoch)return;reading=false;sending=false;authorized=false;ReplyWatch.cancel(this);if(mediaDialog!=null)mediaDialog.dismiss();show();notice(MobileLocale.text("Conversación abierta"));});
            }catch(Exception e){ui.post(()->{if(current==epoch){navigationBusy=false;notice(MobileLocale.text("No pude cambiar de conversación. Comprobando el vínculo."));refresh();}});}
        });
    }
    private void refresh() {
        ui.removeCallbacks(poll);
        if (!active || !prefs.contains("target")) return;
        if (CallService.ownsPolling() || callActive || callConnecting) {
            if (callService != null) callService.requestRefresh();
            return;
        }
        if (reading || capture != null || migrationInProgress || navigationBusy) return;
        reading = true;
        int current = epoch;
        worker.execute(() -> {
            try {
                JSONObject reply = LocalNoticeService.foregroundRead(prefs);
                if(reply.optBoolean("deleted")||reply.optBoolean("switched")){
                    if(current!=epoch)return;
                    authorized=false;
                    channel.replaceDeleted(reply);
                    ui.post(()->{
                        if(current!=epoch)return;
                        reading=false;sending=false;authorized=false;
                        endCall();ReplyWatch.cancel(this);
                        if(mediaDialog!=null)mediaDialog.dismiss();
                        show();
                        notice(reply.optBoolean("switched")?MobileLocale.text("Conversación abierta"):MobileLocale.text("Conversación eliminada en Desktop · Chat nuevo"));
                    });
                    return;
                }
                ui.post(() -> {
                    reading = false;
                    if (!active || current != epoch || CallService.ownsPolling()) return;
                    renderSessionRead(reply,false);
                    maybeMigrate(reply,current);
                });
            } catch (Exception e) {
                android.util.Log.w("PhoenixMobile","Session sync: "+e.getClass().getSimpleName());
                ui.post(() -> {
                    reading = false;
                    if (!active || current != epoch || CallService.ownsPolling()) return;
                    if(callActive&&e instanceof java.io.IOException&&!(e instanceof javax.net.ssl.SSLException)&&!(e instanceof Channel.AccessRejected)){
                        ui.postDelayed(poll,1200);return;
                    }
                    voiceAvailable=false;callAvailable=false;typingAvailable=false;lastTypingPulse=-1; if(callActive||callConnecting)endCall();if(capture!=null)capture.cancel(); access(false, false);
                    String suffix = "";
                    try { suffix = new JSONObject(prefs.getString("target","")).getString("deviceId").substring(0,8); }
                    catch (Exception ignored) { }
                    notice(e instanceof Channel.AccessRejected?MobileLocale.text("Confirma el dispositivo en Desktop → Conectar móvil. Si no aparece, vincula con un QR nuevo · ") + suffix:MobileLocale.text("Reconectando al PC. Comprueba Tailscale y el acceso privado · ") + suffix);
                    ui.postDelayed(poll,5000);
                });
            }
        });
    }
    private void maybeMigrate(JSONObject reply,int current){
        if(migrationInProgress||callActive||callConnecting||capture!=null||CallService.ownsPolling()||
            !channel.migrationDue(reply))return;
        migrationInProgress=true;
        worker.execute(()->{
            boolean migrated=false;
            try{migrated=channel.migrateFromRead(reply);}catch(Exception ignored){/* Keep previously verified target. */}
            final boolean changed=migrated;
            ui.post(()->{
                migrationInProgress=false;
                if(active&&current==epoch){if(changed)notice(MobileLocale.text("Conexión privada integrada · vínculo conservado"));ui.removeCallbacks(poll);ui.postDelayed(poll,800);}
            });
        });
    }
    /** The Activity renders the service's one authenticated snapshot during calls;
     * only ordinary chat owns its own network poll. */
    private void renderSessionRead(JSONObject reply,boolean callOwned){
        navigationAvailable=reply.optBoolean("navigationAvailable");
        if(!active)return;
        // Apply changed host language without disrupting an active call, recording or pending send.
        if(!MobileLocale.language().equals(renderedLocale)&&!callOwned&&!callActive&&!callConnecting&&!sending&&capture==null){
            String draft=field==null?"":field.getText().toString();
            show();
            if(field!=null)field.setText(draft);
            return;
        }
        JSONArray rows=reply.optJSONArray("messages");
        String state=reply.optString("status");
        if(rows==null||state.isEmpty())return;
        photoAvailable=reply.optBoolean("photoAvailable");typingAvailable=reply.optBoolean("typingAvailable",false);voiceAvailable=reply.optBoolean("voiceAvailable"); mediaAvailable=reply.optBoolean("mediaAvailable"); callAvailable=reply.optBoolean("callAvailable");
        if(callActive&&!callAvailable)endCall();
        visibleWebsiteReceipts.clear();
        for(int i=0;i<rows.length();i++){JSONObject row=rows.optJSONObject(i);JSONArray attachments=row==null?null:row.optJSONArray("media");
            if(attachments!=null)for(int j=0;j<attachments.length();j++){JSONObject ref=attachments.optJSONObject(j);
                if(ref!=null&&AttachmentFilePolicy.webPreview(ref.optString("mediaType")))visibleWebsiteReceipts.add(ref.optString("attachmentId"));}}
        if(mediaDialog!=null&&(!mediaAvailable||websiteDialogReceipt!=null&&!visibleWebsiteReceipts.contains(websiteDialogReceipt)))mediaDialog.dismiss();
        visibleSeq=ReplyWatch.latest(rows);

        if(ReplyWatch.enabled(prefs)&&ReplyWatch.hasReply(reply,prefs.getLong("watchAfter",Long.MAX_VALUE)))ReplyWatch.cancel(this);
        displayProgress(reply.optJSONObject("progress"),state);
        access(true, state.equals("running"));
        resumeNativeNoticePermission();
        notice(state.equals("running") ? MobileLocale.text("En curso   ·   Puedes dar indicaciones") : MobileLocale.text("Conectado   ·   PC"));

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
                TextView author=label(delivery ? row.optString("title") : mine ? ("android".equals(row.optString("origin"))?MobileLocale.text("Tú · Android"):"host".equals(row.optString("origin"))?MobileLocale.text("Tú · Host"):MobileLocale.text("Tú")) : "PHOENIX",delivery ? 18 : 12,mine ? GRAY : FIRE,true);
                author.setGravity(mine?Gravity.END:Gravity.START);
                author.setPadding(dp(4),dp(14),dp(4),dp(4));
                feed.addView(author,new LinearLayout.LayoutParams(-1,-2));
                if(!mine)completedProgress(row.optJSONObject("publicProgress"));
                int firstContent=feed.getChildCount();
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
                int endContent=feed.getChildCount();
                appendCopyFooter(feed,row,mine,this::copyPublic);
                if(endContent>firstContent&&feed.getChildCount()>endContent){
                    View footer=feed.getChildAt(endContent);
                    View.OnLongClickListener select=v->{
                        selectResponse(firstContent,endContent,v);
                        return true;
                    };
                    footer.setOnLongClickListener(select);
                    for(int j=firstContent;j<endContent;j++)bindSelection(feed.getChildAt(j),select);
                }
                renderedRows.add(row.toString());
                rowEnds.add(feed.getChildCount());
            }
            scroll.post(()->{if(tail)moveToTail();renderingFeed=false;});
        }
        NativeNoticeWatch.observe(this,reply);LocalNoticeService.observe(this,reply);
        if(!callOwned&&!CallService.ownsPolling())ui.postDelayed(poll,state.equals("running")?750:PhoneTools.conserve(this)?8000:3000);
    }
    private AlertDialog mediaDialog;
    private String websiteDialogReceipt;
    private final java.util.Set<String> visibleWebsiteReceipts=new java.util.HashSet<>();
    private void attachment(JSONObject ref) {
        if(ref==null)return;
        String name=AttachmentFilePolicy.safeName(ref.optString("name",MobileLocale.text("Adjunto"))),type=AttachmentFilePolicy.safeMime(ref.optString("mediaType",""));
        long size=ref.optLong("bytes",0);
        LinearLayout card=new LinearLayout(this);card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(panel(0xfff7f0eb,18));card.setPadding(dp(12),dp(10),dp(12),dp(10));
        LinearLayout.LayoutParams box=new LinearLayout.LayoutParams(-1,-2);box.setMargins(0,dp(5),0,dp(8));feed.addView(card,box);
        TextView title=label(name,15,INK,true);title.setMaxLines(2);card.addView(title);
        String meta=(AttachmentFilePolicy.webPreview(type)?MobileLocale.text("Página HTML"):type)+(size>0?"  \u00b7  "+android.text.format.Formatter.formatShortFileSize(this,size):"");
        card.addView(label(meta,11,GRAY,false));
        if(AttachmentFilePolicy.inlineImage(type,size)){
            ImageView image=new ImageView(this);image.setAdjustViewBounds(true);image.setMaxHeight(dp(300));image.setContentDescription(name);
            image.setVisibility(View.GONE);card.addView(image,new LinearLayout.LayoutParams(-1,-2));
            Button preview=button(MobileLocale.text("Ver en el chat"),false);card.addView(preview);
            preview.setEnabled(mediaAvailable);
            preview.setOnClickListener(v->loadInlineImage(ref,preview,image));
            image.setOnClickListener(v->attachmentAction(ref,name,type,"open",preview));
            // Avoid large automatic transfers while the voice service owns the channel.
            if(mediaAvailable&&size<=12L*1024*1024&&!CallService.ownsPolling())preview.post(()->{
                if(preview.isAttachedToWindow()&&active&&authorized&&preview.isEnabled()&&inlinePreviewsInFlight<3)loadInlineImage(ref,preview,image);
            });
        }
        LinearLayout actions=new LinearLayout(this);actions.setGravity(Gravity.CENTER_VERTICAL);card.addView(actions);
        Button open=button(AttachmentFilePolicy.webPreview(type)?MobileLocale.text("Ver página"):type.startsWith("audio/")?MobileLocale.text("Reproducir"):MobileLocale.text("Abrir"),false);
        Button download=button(MobileLocale.text("Descargar"),false),share=button(MobileLocale.text("Compartir"),false);
        boolean webTooLarge=AttachmentFilePolicy.webPreview(type)&&!WebsitePreviewPolicy.canPreview(size);
        for(Button action:new Button[]{open,download,share}){
            action.setEnabled(mediaAvailable);action.setTextSize(12);action.setContentDescription(action.getText()+" "+name);
            actions.addView(action,new LinearLayout.LayoutParams(0,-2,1));
        }
        if(webTooLarge){open.setEnabled(false);card.addView(label(MobileLocale.text("La página supera el límite de vista previa. Puedes descargar o compartir el HTML."),12,GRAY,false));}
        open.setOnClickListener(v->attachmentAction(ref,name,type,"open",open));
        download.setOnClickListener(v->attachmentAction(ref,name,type,"download",download));
        share.setOnClickListener(v->attachmentAction(ref,name,type,"share",share));
    }

    private boolean attachmentAllowed(int current){return active&&authorized&&mediaAvailable&&current==epoch;}
    private void loadInlineImage(JSONObject ref,Button preview,ImageView image){
        if(!active||!authorized||!mediaAvailable||!preview.isEnabled())return;
        int current=epoch;preview.setEnabled(false);preview.setText(MobileLocale.text("Cargando imagen\u2026"));inlinePreviewsInFlight++;
        attachmentWorker.execute(()->{
            java.io.File file=null;
            try{
                file=java.io.File.createTempFile("phoenix-attachment-",".bin",getCacheDir());
                MobileAttachment.fetchTo(channel,ref,()->attachmentAllowed(current),file);
                BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;
                BitmapFactory.decodeFile(file.getAbsolutePath(),bounds);
                if(bounds.outWidth<=0||bounds.outHeight<=0||bounds.outWidth>32768||bounds.outHeight>32768)throw new IllegalStateException("Invalid image");
                BitmapFactory.Options options=new BitmapFactory.Options();options.inSampleSize=1;
                while(Math.max(bounds.outWidth,bounds.outHeight)/options.inSampleSize>1600)options.inSampleSize*=2;
                Bitmap bitmap=BitmapFactory.decodeFile(file.getAbsolutePath(),options);
                if(bitmap==null)throw new IllegalStateException("Image unsupported");
                ui.post(()->{
                    if(!attachmentAllowed(current)||!image.isAttachedToWindow()){bitmap.recycle();if(current==epoch&&preview.isAttachedToWindow()){preview.setText(MobileLocale.text("Ver en el chat"));preview.setEnabled(mediaAvailable);}return;}
                    image.setImageBitmap(bitmap);image.setVisibility(View.VISIBLE);preview.setVisibility(View.GONE);
                });
            }catch(Exception ex){ui.post(()->{
                if(current==epoch&&preview.isAttachedToWindow()){preview.setText(MobileLocale.text("Ver en el chat"));preview.setEnabled(mediaAvailable);}
            });}
            finally{if(file!=null)file.delete();ui.post(()->inlinePreviewsInFlight=Math.max(0,inlinePreviewsInFlight-1));}
        });
    }

    private void attachmentAction(JSONObject ref,String name,String type,String action,Button control){
        if(!active||!authorized||!mediaAvailable)return;
        boolean webOpen=action.equals("open")&&AttachmentFilePolicy.webPreview(type);
        if(webOpen&&!visibleWebsiteReceipts.contains(ref.optString("attachmentId")))return;
        if(webOpen&&!WebsitePreviewPolicy.canPreview(ref.optLong("bytes",0))){
            notice(MobileLocale.text("La página supera el límite de vista previa. Puedes descargar o compartir el HTML."));return;
        }
        int current=epoch;control.setEnabled(false);notice(MobileLocale.text("Preparando adjunto privado."));
        attachmentWorker.execute(()->{
            java.io.File file=null;boolean handedOff=false;
            try{
                if(action.equals("open")&&AttachmentFilePolicy.nativePreview(type)){
                    byte[] bytes=MobileAttachment.fetch(channel,ref,()->attachmentAllowed(current));
                    ui.post(()->{
                        control.setEnabled(authorized&&mediaAvailable);
                        if(attachmentAllowed(current)&&(!webOpen||visibleWebsiteReceipts.contains(ref.optString("attachmentId"))))showAttachment(name,type,bytes,ref.optString("attachmentId"));else java.util.Arrays.fill(bytes,(byte)0);
                    });
                    return;
                }
                file=java.io.File.createTempFile("phoenix-attachment-",".bin",getCacheDir());
                MobileAttachment.fetchTo(channel,ref,()->attachmentAllowed(current),file);
                if(!attachmentAllowed(current))throw new SecurityException();
                if(action.equals("download")){
                    AttachmentExports.download(this,file,name,type);
                    ui.post(()->{control.setEnabled(authorized&&mediaAvailable);if(current==epoch)notice(MobileLocale.text("Descargado en Descargas / PHOENIX: ")+name);});
                }else{
                    android.content.Intent chooser=AttachmentExports.chooser(this,file,name,type,action.equals("share"));
                    final java.io.File shared=file;
                    handedOff=true;
                    ui.post(()->{
                        control.setEnabled(authorized&&mediaAvailable);
                        if(!attachmentAllowed(current)){shared.delete();return;}
                        try{startActivity(chooser);}catch(RuntimeException ex){shared.delete();notice(MobileLocale.text("No hay una aplicaci\u00f3n compatible. Puedes descargar el archivo."));}
                    });
                }
            }catch(Exception ex){ui.post(()->{control.setEnabled(authorized&&mediaAvailable);if(current==epoch)notice(MobileLocale.text("No se pudo preparar el adjunto."));});}
            finally{if(file!=null&&!handedOff)file.delete();}
        });
    }
    private void showAttachment(String name,String type,byte[] bytes,String receipt) {
        if(mediaDialog!=null)mediaDialog.dismiss();
        websiteDialogReceipt=AttachmentFilePolicy.webPreview(type)?receipt:null;
        PrivateWebsitePreview pendingWebsite=null;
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
                content.addView(img);mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton(MobileLocale.text("Cerrar"),null).create();
                mediaDialog.setOnDismissListener(v->bitmap.recycle());
            } else if(AttachmentFilePolicy.webPreview(type)) {
                TextView notice=label(MobileLocale.text("Vista web privada sin scripts ni conexión externa. Descarga o comparte el HTML original si lo necesitas."),12,GRAY,false);
                content.addView(notice);
                if(!WebsitePreviewPolicy.canPreview(bytes.length))throw new IllegalArgumentException("HTML preview size");
                PrivateWebsitePreview page=new PrivateWebsitePreview(this,bytes);pendingWebsite=page;
                content.addView(page,new LinearLayout.LayoutParams(-1,Math.max(dp(240),getResources().getDisplayMetrics().heightPixels*2/3)));
                mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton(MobileLocale.text("Cerrar"),null).create();
                mediaDialog.setOnDismissListener(v->page.close());
            } else if(type.startsWith("text/")) {
                ScrollView sc=new ScrollView(this);TextView text=label(new String(bytes,java.nio.charset.StandardCharsets.UTF_8).substring(0,Math.min(new String(bytes,java.nio.charset.StandardCharsets.UTF_8).length(),16000)),15,INK,false);
                text.setTextIsSelectable(true);sc.addView(text);content.addView(sc);
                mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton(MobileLocale.text("Cerrar"),null).create();
            } else if(type.startsWith("audio/")||type.startsWith("video/")||type.equals("application/pdf")) {
                java.io.File file=java.io.File.createTempFile("private-media-",".bin",getCacheDir());
                try(java.io.FileOutputStream out=new java.io.FileOutputStream(file)){out.write(bytes);}
                if(type.equals("application/pdf")){
                    android.os.ParcelFileDescriptor fd=android.os.ParcelFileDescriptor.open(file,android.os.ParcelFileDescriptor.MODE_READ_ONLY);
                    android.graphics.pdf.PdfRenderer pdf=new android.graphics.pdf.PdfRenderer(fd);
                    ImageView image=new ImageView(this);image.setAdjustViewBounds(true);content.addView(image);
                    LinearLayout row=new LinearLayout(this); Button prev=button(MobileLocale.text("Anterior"),false),next=button(MobileLocale.text("Siguiente"),false);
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
                    mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton(MobileLocale.text("Cerrar"),null).create();
                    mediaDialog.setOnDismissListener(v->{if(rendered[0]!=null)rendered[0].recycle();pdf.close();file.delete();});
                }else if(type.startsWith("audio/")){
                    android.media.MediaPlayer player=new android.media.MediaPlayer();
                    player.setAudioAttributes(new android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA).setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC).build());
                    TextView elapsed=label(MobileLocale.text("Preparando audio…"),14,GRAY,false);content.addView(elapsed);
                    SeekBar seek=new SeekBar(this);seek.setEnabled(false);content.addView(seek);
                    Button play=button(MobileLocale.text("Reproducir"),true);play.setEnabled(false);content.addView(play);
                    final boolean[] closed={false},ready={false};
                    Runnable tick=new Runnable(){public void run(){if(closed[0]||!ready[0])return;try{int position=player.getCurrentPosition(),length=player.getDuration();seek.setProgress(position);elapsed.setText(audioTime(position)+" / "+audioTime(length));if(player.isPlaying())ui.postDelayed(this,250);}catch(IllegalStateException ignored){}}};
                    player.setOnPreparedListener(mp->{if(closed[0])return;ready[0]=true;seek.setMax(mp.getDuration());seek.setEnabled(true);play.setEnabled(true);tick.run();});
                    player.setOnCompletionListener(mp->{play.setText(MobileLocale.text("Reproducir"));tick.run();});
                    player.setOnErrorListener((mp,a,b)->{ready[0]=false;play.setEnabled(false);seek.setEnabled(false);elapsed.setText(MobileLocale.text("No se pudo reproducir este audio"));return true;});
                    seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){public void onStartTrackingTouch(SeekBar bar){}public void onStopTrackingTouch(SeekBar bar){if(ready[0]&&!closed[0]){player.seekTo(bar.getProgress());tick.run();}}public void onProgressChanged(SeekBar bar,int progress,boolean user){if(user&&ready[0])elapsed.setText(audioTime(progress)+" / "+audioTime(bar.getMax()));}});
                    play.setOnClickListener(v->{if(!ready[0]||closed[0])return;if(player.isPlaying()){player.pause();play.setText(MobileLocale.text("Reproducir"));}else{player.start();play.setText(MobileLocale.text("Pausar"));tick.run();}});
                    mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton(MobileLocale.text("Cerrar"),null).create();
                    mediaDialog.setOnDismissListener(v->{closed[0]=true;ui.removeCallbacks(tick);player.release();file.delete();});
                    try{player.setDataSource(file.getAbsolutePath());player.prepareAsync();}catch(Exception ex){player.release();closed[0]=true;file.delete();throw ex;}
                }else{
                    VideoView video=new VideoView(this);video.setVideoPath(file.getAbsolutePath());
                    MediaController controller=new MediaController(this);controller.setAnchorView(video);video.setMediaController(controller);
                    content.addView(video,new LinearLayout.LayoutParams(-1,dp(245)));
                    Button play=button(MobileLocale.text("Reproducir"),true);content.addView(play);play.setOnClickListener(v->{if(video.isPlaying()){video.pause();play.setText(MobileLocale.text("Reproducir"));}else{video.start();play.setText(MobileLocale.text("Pausar"));}});
                    mediaDialog=new AlertDialog.Builder(this).setTitle(name).setView(content).setPositiveButton(MobileLocale.text("Cerrar"),null).create();
                    mediaDialog.setOnDismissListener(v->{video.stopPlayback();file.delete();});
                }
            } else {
                mediaDialog=new AlertDialog.Builder(this).setTitle(name).setMessage(MobileLocale.text("Archivo recibido y verificado. La vista nativa para este formato aún no está disponible.")).setPositiveButton(MobileLocale.text("Cerrar"),null).create();
            }
            Window mediaWindow=mediaDialog.getWindow();
            if(mediaWindow==null){mediaDialog.dismiss();throw new IllegalStateException("Missing media window");}
            if(screenCaptureAllowed)mediaWindow.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else mediaWindow.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            mediaDialog.show();
        }catch(Exception ex){if(pendingWebsite!=null)pendingWebsite.close();notice(MobileLocale.text("No se pudo mostrar el archivo."));}
        finally{java.util.Arrays.fill(bytes,(byte)0);}
    }
    private void moveToTail(){if(scroll==null||feed==null)return;boolean previous=renderingFeed;renderingFeed=true;scroll.scrollTo(0,Math.max(0,chatTimeline.getHeight()-scroll.getHeight()));if(latest!=null)latest.setVisibility(View.GONE);followTail=true;renderingFeed=previous;}
    private static String audioTime(int milliseconds){int seconds=Math.max(0,milliseconds/1000);return String.format(java.util.Locale.ROOT,"%d:%02d",seconds/60,seconds%60);}
    private void toggleScreenCapture(){
        if(screenCaptureAllowed){prefs.edit().putBoolean("allow_screenshots",false).apply();screenCaptureAllowed=false;getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);notice(MobileLocale.text("Capturas protegidas"));return;}
        new AlertDialog.Builder(this).setTitle(MobileLocale.text("Permitir capturas de prueba")).setMessage(MobileLocale.text("La pantalla puede contener conversaciones privadas. Podrás volver a protegerla desde este menú. La invitación y el acceso seguirán protegidos.")).setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Permitir"),(dialog,which)->{prefs.edit().putBoolean("allow_screenshots",true).apply();screenCaptureAllowed=true;getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);notice(MobileLocale.text("Capturas permitidas"));}).show();
    }
    /** A genuine, completed public advance is presentation metadata, never a chat reply. */
    private void completedProgress(JSONObject summary){
        if(summary==null)return;
        String title=summary.optString("title",""),paragraph=summary.optString("paragraph","");
        if(title.trim().isEmpty()||paragraph.trim().isEmpty()||title.length()>200||paragraph.length()>2000)return;
        LinearLayout card=new LinearLayout(this);card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(panel(0xfff7f0eb,14));card.setPadding(dp(12),dp(6),dp(12),dp(6));
        LinearLayout.LayoutParams box=new LinearLayout.LayoutParams(-1,-2);box.setMargins(dp(4),0,dp(4),dp(8));
        TextView heading=label(title,12,GRAY,true);heading.setPadding(0,dp(2),0,dp(2));card.addView(heading);
        TextView body=label(paragraph,13,INK,false);body.setPadding(0,dp(2),0,dp(3));body.setLineSpacing(dp(2),1);
        body.setTextIsSelectable(true);card.addView(body);feed.addView(card,box);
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
            progressTitle.setText(activity.equals("thinking")?title:MobileLocale.text("Último avance · ")+activityLabel(activity));
            progressBody.setText(paragraph);progressBody.setVisibility(View.VISIBLE);
        }
    }
    private String activityLabel(String value){switch(value){case "searching-tools":return MobileLocale.text("Buscando herramientas");case "searching":return MobileLocale.text("Buscando fuentes");case "browsing":return MobileLocale.text("Navegando");case "reading":return MobileLocale.text("Leyendo");case "writing":return MobileLocale.text("Escribiendo");case "executing":return MobileLocale.text("Ejecutando");case "verifying":return MobileLocale.text("Verificando");case "generating-image":return MobileLocale.text("Generando imagen");case "running-tools":return MobileLocale.text("Herramientas en ejecución");case "thinking":return MobileLocale.text("Actividad de razonamiento");default:return MobileLocale.text("Preparando respuesta");}}

    private void callNotice(String message,String activity){if(callStatus!=null)callStatus.setText(message);if(callAvatar!=null)callAvatar.activity(activity);notice(message);}
    private void selectCallView(boolean chat,boolean save){
        if(callScreen==null)return;
        chatView=chat;
        if(save)prefs.edit().putBoolean("callWithChat",chat).apply();
        if(callBar.getParent()!=null)((ViewGroup)callBar.getParent()).removeView(callBar);
        switchView.setText(chat?MobileLocale.text("Ver a Finix"):MobileLocale.text("Ver chat"));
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
        final android.media.AudioManager audioManager=callService==null?null:callService.audioManager(); if(audioManager==null||!callActive)return;
        AlertDialog.Builder menu=new AlertDialog.Builder(this).setTitle(MobileLocale.text("Salida de la llamada"));
        if(Build.VERSION.SDK_INT>=31){
            java.util.List<android.media.AudioDeviceInfo> devices=audioManager.getAvailableCommunicationDevices();
            String[] names=new String[devices.size()];
            int selected=-1;
            android.media.AudioDeviceInfo current=audioManager.getCommunicationDevice();
            for(int i=0;i<devices.size();i++){
                android.media.AudioDeviceInfo d=devices.get(i);
                if(current!=null&&current.getId()==d.getId())selected=i;
                switch(d.getType()){
                    case android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER:names[i]=MobileLocale.text("Altavoz");break;
                    case android.media.AudioDeviceInfo.TYPE_BUILTIN_EARPIECE:names[i]=MobileLocale.text("Auricular del teléfono");break;
                    case android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
                    case android.media.AudioDeviceInfo.TYPE_BLE_HEADSET:names[i]=MobileLocale.text("Bluetooth · ")+d.getProductName();break;
                    default:names[i]=d.getProductName().toString();
                }
            }
            menu.setSingleChoiceItems(names,selected,(dialog,i)->{
                dialog.dismiss();if(!callActive||audioManager==null)return;
                try{if(audioManager.setCommunicationDevice(devices.get(i)))return;}catch(RuntimeException ignored){}
                callNotice(MobileLocale.text("No se pudo cambiar la salida de audio"),"idle");
            });
        }else{
            menu.setSingleChoiceItems(new String[]{MobileLocale.text("Altavoz"),MobileLocale.text("Auricular o salida del sistema")},audioManager.isSpeakerphoneOn()?0:1,
                (dialog,i)->{dialog.dismiss();if(callActive&&audioManager!=null)audioManager.setSpeakerphoneOn(i==0);});
        }
        menu.setNegativeButton(MobileLocale.text("Cancelar"),null).show();
    }
    private void openCallScreen(){
        callScreen=new Dialog(this,android.R.style.Theme_Material_Light_NoActionBar);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        callScreen.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(!screenCaptureAllowed)callScreen.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout content=callHome=new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);content.setGravity(Gravity.CENTER);
        content.setPadding(dp(16),dp(36),dp(16),dp(36));content.setBackgroundColor(PAPER);
        TextView brand=label(MobileLocale.text("PHOENIX  ·  VOZ PRIVADA"),12,FIRE,true);brand.setLetterSpacing(.12f);content.addView(brand);
        callAvatar=new FinixView(this);
        content.addView(callAvatar,new LinearLayout.LayoutParams(dp(232),0,1));
        content.addView(label("Finix",32,INK,true));
        callStatus=label(MobileLocale.text("Llamando a Finix…"),16,GRAY,false);callStatus.setGravity(Gravity.CENTER);content.addView(callStatus);
        TextView interrupt=label(MobileLocale.text("Interrumpir respuesta"),15,FIRE,true);
        interrupt.setGravity(Gravity.CENTER);interrupt.setPadding(dp(12),dp(16),dp(12),dp(16));
        interrupt.setOnClickListener(v->{if(callService!=null)callService.interrupt();});
        content.addView(interrupt);
        android.widget.CheckBox duplex=new android.widget.CheckBox(this);
        duplex.setText(MobileLocale.text("Interrumpir con mi voz"));duplex.setTextColor(INK);duplex.setChecked(prefs.getBoolean("duplex",false));
        duplex.setOnCheckedChangeListener((button,enabled)->{
            prefs.edit().putBoolean("duplex",enabled).apply();
            if(callService!=null)callService.duplexChanged(enabled);
        });
        content.addView(duplex);
        callBar=new LinearLayout(this);callBar.setGravity(Gravity.CENTER_VERTICAL);
        elapsedCall=new Chronometer(this);elapsedCall.setTextSize(13);elapsedCall.setTextColor(GRAY);
        elapsedCall.setBase(SystemClock.elapsedRealtime());elapsedCall.setGravity(Gravity.CENTER);
        callBar.addView(elapsedCall,new LinearLayout.LayoutParams(dp(54),-1));
        switchView=callButton(MobileLocale.text("Ver chat"));switchView.setOnClickListener(v->selectCallView(!chatView,true));
        callBar.addView(switchView,new LinearLayout.LayoutParams(0,dp(46),1.35f));
        audioChoice=callButton(MobileLocale.text("Audio"));audioChoice.setOnClickListener(v->chooseOutput());
        LinearLayout.LayoutParams audioParams=new LinearLayout.LayoutParams(0,dp(46),1);
        audioParams.setMargins(dp(4),0,dp(4),0);callBar.addView(audioChoice,audioParams);
        callMic=new MobileIconButton(this,MobileIconButton.Glyph.MICROPHONE,FIRE);
        callMic.setBackground(panel(0xfff4e8df,24));callMic.setContentDescription(MobileLocale.text("Silenciar micrófono"));
        callMic.setEnabled(false);callMic.setOnClickListener(v->toggleVoice());
        callBar.addView(callMic,new LinearLayout.LayoutParams(dp(48),dp(48)));
        MobileIconButton hang=new MobileIconButton(this,MobileIconButton.Glyph.END_CALL,Color.WHITE);
        hang.setBackground(panel(0xffb93432,24));hang.setContentDescription(MobileLocale.text("Colgar"));hang.setOnClickListener(v->endCall());
        LinearLayout.LayoutParams endParams=new LinearLayout.LayoutParams(dp(48),dp(48));endParams.setMargins(dp(4),0,0,0);
        callBar.addView(hang,endParams);
        callScreen.setContentView(content);callScreen.setCancelable(false);
        selectCallView(prefs.getBoolean("callWithChat",false),false);callAvatar.activity("preparing");
    }
    private void toggleCall(){
        if(navigationBusy)return;
        if(callActive||callConnecting){endCall();return;}
        if(!active||!authorized||!callAvailable)return;
        if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED){callPermissionPending=true;requestingMic=true;requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO},31);return;}
        beginCall();
    }
    private void beginCall(){
        if(!active||!authorized||!callAvailable||callActive||callConnecting)return;
        if(migrationInProgress){ui.postDelayed(this::beginCall,500);return;}
        if(capture!=null){notice(MobileLocale.text("Termina la nota de voz antes de llamar."));return;}
        try{
            android.content.Intent intent=new android.content.Intent(this,CallService.class).setAction(CallService.START);
            startForegroundService(intent);
            if(!callBound)callBound=bindService(new android.content.Intent(this,CallService.class),callConnection,BIND_AUTO_CREATE);
        }catch(RuntimeException ex){notice(MobileLocale.text("Android no pudo iniciar la llamada en segundo plano."));}
    }
    private void endCall(){
        if(callService!=null)callService.end(MobileLocale.text("Llamada finalizada"));
        else if(callActive||callConnecting)stopService(new android.content.Intent(this,CallService.class));
        callActive=false;callConnecting=false;awaitingReply=false;dismissCallView();
    }
    private void dismissCallView(){
        if(callAvatar!=null){callAvatar.destroy();callAvatar=null;}
        if(callScreen!=null){Dialog dialog=callScreen;callScreen=null;dialog.dismiss();}callStatus=null;callMic=null;
        if(elapsedCall!=null)elapsedCall.stop();
        if(callBar!=null&&callBar.getParent()!=null)((ViewGroup)callBar.getParent()).removeView(callBar);
        callBar=null;callHome=null;switchView=null;audioChoice=null;elapsedCall=null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(call!=null){call.glyph(MobileIconButton.Glyph.CALL);call.setContentDescription(MobileLocale.text("Iniciar llamada de voz"));call.setVisibility(View.VISIBLE);call.setEnabled(authorized&&callAvailable);}
        if(voice!=null){voice.setVisibility(View.VISIBLE);voice.setEnabled(authorized&&voiceAvailable);}
    }
    private void updateCallView(CallService.Snapshot snapshot){
        boolean was=callActive||callConnecting;
        callActive=snapshot.connected;callConnecting=snapshot.connecting;callMuted=snapshot.muted;awaitingReply=snapshot.awaitingReply;
        if(!active)return;
        if(callActive||callConnecting){
            ui.removeCallbacks(poll);
            if(callScreen==null)openCallScreen();
            else if(!chatView&&!callScreen.isShowing())selectCallView(false,false);
            if(elapsedCall!=null&&snapshot.connected){elapsedCall.setBase(snapshot.connectedAt);elapsedCall.start();}
            if(callMic!=null){callMic.setEnabled(snapshot.connected);callMic.glyph(callMuted?MobileIconButton.Glyph.MIC_MUTED:MobileIconButton.Glyph.MICROPHONE);callMic.setContentDescription(callMuted?MobileLocale.text("Activar micrófono"):MobileLocale.text("Silenciar micrófono"));}
            if(call!=null)call.setVisibility(View.GONE);if(voice!=null)voice.setVisibility(View.GONE);
            callNotice(snapshot.message,snapshot.activity);
        }else if(was||callScreen!=null){dismissCallView();notice(snapshot.message);refresh();if(pendingUpdate!=null&&announcedVersion!=pendingUpdate.code)showUpdate();}
    }
    private void toggleVoice(){
        if(navigationBusy)return;
        if(callActive){if(callService!=null)callService.toggleMute();return;}
        if(capture!=null){capture.finish();voice.setEnabled(false);notice(MobileLocale.text("Procesando voz."));return;}
        if(!active||!authorized||!voiceAvailable)return;
        if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED){notePermissionPending=true;requestingMic=true;requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO},31);return;}
        startVoice();
    }
    private void resumeMicrophonePermission(){
        if(!active||requestingMic)return;
        if(callPermissionPending){callPermissionPending=false;if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED)beginCall();else notice(MobileLocale.text("Concede el permiso de micrófono para llamar."));}
        if(notePermissionPending){notePermissionPending=false;if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)==android.content.pm.PackageManager.PERMISSION_GRANTED)startVoice();else notice(MobileLocale.text("Concede el permiso de micrófono para grabar."));}
    }
    @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] grants){
        super.onRequestPermissionsResult(request,permissions,grants);
        if(request==75&&grants.length>0&&grants[0]==android.content.pm.PackageManager.PERMISSION_GRANTED)armWatch();
        if(request==76){
            pendingNativeNoticeGrant=grants.length>0&&grants[0]==android.content.pm.PackageManager.PERMISSION_GRANTED;
            resumeNativeNoticePermission();
        }
        if(request==32&&grants.length>0&&grants[0]==android.content.pm.PackageManager.PERMISSION_GRANTED&&active)scanQrCamera();
        if(request==31){requestingMic=false;ui.post(this::resumeMicrophonePermission);}
    }
    private void startVoice(){
        if(capture!=null||!active||!authorized||!voiceAvailable||callActive||callConnecting)return;
        if(checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED)return;
        int current=epoch,token=++captureToken;
        ui.removeCallbacks(poll);voice.glyph(MobileIconButton.Glyph.STOP);voice.setContentDescription(MobileLocale.text("Terminar y enviar nota de voz"));submit.setEnabled(false);field.setEnabled(false);notice(MobileLocale.text("Micrófono activo · toca Parar para enviar"));
        capture=new VoiceCapture(channel,result->ui.post(()->{
            if(token!=captureToken)return;capture=null;
            if(current!=epoch||!active)return;
            voice.glyph(MobileIconButton.Glyph.MICROPHONE);voice.setContentDescription(MobileLocale.text("Grabar nota de voz"));access(authorized,false);notice(MobileLocale.text(result));refresh();
        }),true,false,()->{},()->{});capture.start();
    }
    private final Runnable poll = this::refresh;
    private final Runnable updatePoll=new Runnable(){public void run(){if(!active)return;checkUpdate(false);ui.postDelayed(this,900000);}};
    private void updateSettings(){
        LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setPadding(dp(24),dp(12),dp(24),dp(12));
        Switch automatic=new Switch(this);automatic.setText(MobileLocale.text("Descargar automáticamente por Wi-Fi"));automatic.setChecked(updatePrefs.getBoolean("auto_wifi",true));automatic.setOnCheckedChangeListener((v,checked)->updatePrefs.edit().putBoolean("auto_wifi",checked).apply());panel.addView(automatic);
        panel.addView(label(MobileLocale.text("Busca versiones estables verificadas al abrir la aplicación. Android te pedirá instalarla y conservará esta vinculación."),14,GRAY,false));
        new AlertDialog.Builder(this).setTitle(MobileLocale.text("Actualizaciones de PHOENIX")).setView(panel).setNegativeButton(MobileLocale.text("Cerrar"),null).setPositiveButton(MobileLocale.text("Buscar ahora"),(d,i)->checkUpdate(true)).show();
    }
    private void checkUpdate(boolean manual){
        if(updater==null||!active||callActive||callConnecting)return;
        long now=System.currentTimeMillis();if(!manual&&now-lastUpdateCheck<900000)return;lastUpdateCheck=now;
        if(manual)notice(MobileLocale.text("Buscando actualizaciones seguras…"));
        updater.check(updatePrefs.getBoolean("auto_wifi",true)&&updater.wifi(),(release,error)->ui.post(()->{
            if(isFinishing())return;
            if(error!=null){if(manual&&active)notice(error);return;}
            if(release==null){if(manual&&active)notice(MobileLocale.text("Estás usando la última versión estable"));return;}
            pendingUpdate=release;if(active&&!callActive&&!callConnecting&&(manual||announcedVersion!=release.code))showUpdate();
        }));
    }
    private void showUpdate(){
        if(pendingUpdate==null||updateDialogOpen||callActive||callConnecting||!active||isFinishing())return;
        AndroidUpdater.Release release=pendingUpdate;announcedVersion=release.code;updateDialogOpen=true;
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle(MobileLocale.text("PHOENIX Mobile ")+release.version+MobileLocale.text(" disponible"))
            .setMessage(release.ready?MobileLocale.text("La APK estable está descargada y verificada con la firma original. Conserva tu vinculación al instalar."):MobileLocale.text("Hay una versión estable nueva. Puedes descargarla aquí y Android te solicitará confirmar la instalación."))
            .setNegativeButton(MobileLocale.text("Más tarde"),null).setPositiveButton(release.ready?MobileLocale.text("Instalar"):MobileLocale.text("Descargar"),(d,i)->{
                if(release.ready)requestInstall(release);else{notice(MobileLocale.text("Descargando versión estable…"));updater.fetch(release,(result,error)->ui.post(()->{if(isFinishing())return;if(error!=null){if(active)notice(error);return;}pendingUpdate=result;if(active&&!callActive&&!callConnecting)showUpdate();}));}
            }).create();dialog.setOnDismissListener(d->updateDialogOpen=false);dialog.show();
    }
    private void requestInstall(AndroidUpdater.Release release){
        if(!updater.canInstall()){pendingInstall=release;try{startActivity(updater.permissionIntent());}catch(Exception e){pendingInstall=null;notice(MobileLocale.text("Android no permite instalar desde esta aplicación."));}return;}
        updater.install(release,intent->ui.post(()->{if(active&&!isFinishing())try{startActivity(intent);}catch(Exception ex){notice(MobileLocale.text("No se pudo abrir el instalador de Android."));}}),error->ui.post(()->{if(active&&!isFinishing())notice(error);}));
    }
    private void resumeUpdate(){
        if(updater==null)return;
        if(pendingInstall!=null){AndroidUpdater.Release release=pendingInstall;pendingInstall=null;if(updater.canInstall())requestInstall(release);else notice(MobileLocale.text("Instalación no autorizada; conservas la versión actual."));}
        else if(pendingUpdate!=null&&announcedVersion!=pendingUpdate.code)showUpdate();
        ui.removeCallbacks(updatePoll);ui.post(updatePoll);
    }

    /** One brief advisory signal while editing; no draft text or message content is sent. */
    private void sendTypingPulse(){
        if(navigationBusy)return;
        if(!active||!authorized||!typingAvailable||sending||field==null||!field.hasFocus())return;
        long at=SystemClock.elapsedRealtime();
        if(!TypingPulsePolicy.offer(at,lastTypingPulse,true))return;
        lastTypingPulse=at;int current=epoch;
        String target=prefs.getString("target","");
        worker.execute(()->{
            if(current!=epoch||!active||!authorized||!typingAvailable||sending
                ||!TypingPulsePolicy.fresh(SystemClock.elapsedRealtime(),at))return;
            try{channel.activity(at,target);}catch(Exception ignored){/* A dropped presence pulse is never a chat failure. */}
        });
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
                    if(callActive&&"chat.send".equals(kind)&&callService!=null)callService.expectReply();
                    sending = false; submit.setEnabled(authorized); refresh();
                });
            } catch (Exception e) {
                ui.post(() -> {
                    if (current != epoch) return;
                    sending = false; submit.setEnabled(authorized);
                    new AlertDialog.Builder(this).setMessage(MobileLocale.text("No recibí confirmación. Revisa el chat antes de repetir.")).setPositiveButton(MobileLocale.text("Cerrar"),null).show();
                });
            }
        });
    }
    @Override protected void onStart(){super.onStart();if(!callBound)callBound=bindService(new android.content.Intent(this,CallService.class),callConnection,BIND_AUTO_CREATE);}
    @Override protected void onStop(){if(callBound){if(callService!=null)callService.unobserve(callObserver);unbindService(callConnection);callBound=false;callService=null;}super.onStop();}
    @Override protected void onResume() { super.onResume(); if(finix!=null)finix.onResume(); active=true; NativeNoticeWatch.foreground(true); LocalNoticeService.foreground(true); if(LocalNoticeService.enabled(prefs)){LocalNoticeService.ensureScheduled(this);if(!LocalNoticeService.running())LocalNoticeService.start(this);}else NativeNoticeWatch.ensureScheduled(this); screenCaptureAllowed=prefs.contains("target")&&prefs.getBoolean("allow_screenshots",false);if(screenCaptureAllowed)getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); if(callService!=null)updateCallView(callService.snapshot()); resumeMicrophonePermission();resumeNativeNoticePermission();refresh();resumeUpdate(); }
    @Override protected void onPause() { if(selectionDialog!=null)selectionDialog.dismiss();active=false;NativeNoticeWatch.foreground(false);LocalNoticeService.foreground(false);screenCaptureAllowed=false;getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); if(qrCamera!=null){qrCamera.close();qrCamera=null;} if(callScreen!=null)callScreen.hide(); if(mediaDialog!=null)mediaDialog.dismiss(); if(finix!=null)finix.onPause(); if(capture!=null) capture.cancel(); ui.removeCallbacks(poll);ui.removeCallbacks(updatePoll); super.onPause(); }
    @Override protected void onDestroy() { epoch++; if(mediaDialog!=null)mediaDialog.dismiss(); if(qrCamera!=null){qrCamera.close();qrCamera=null;} dismissCallView(); if(finix!=null)finix.destroy(); if(capture!=null) capture.cancel(); worker.shutdownNow(); attachmentWorker.shutdownNow(); super.onDestroy(); }

}
