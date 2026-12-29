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
    private SharedPreferences prefs;
    private Channel channel;
    private LinearLayout root, feed;
    private ScrollView scroll;
    private TextView status;
    private EditText field;
    private Button submit, stop;
    private String last = "";
    private boolean active, reading, authorized, sending;
    private int epoch;
    private static final int INK = 0xff302820, FIRE = 0xffad4528, GRAY = 0xff706861, PAPER = 0xfffaf8f4;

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
        v.setBackground(panel(primary ? FIRE : 0xfff4e8df,18));
        v.setPadding(dp(14),0,dp(14),0);
        v.setMinHeight(dp(50));
        return v;
    }
    private void notice(String s) { status.setText(s); }
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        prefs = getSharedPreferences("private",MODE_PRIVATE);
        channel = new Channel(prefs);
        show();
    }
    private void show() {
        epoch++;
        last = "";
        boolean linked = prefs.contains("target");
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(PAPER);
        root.setOnApplyWindowInsetsListener((v,i) -> {
            v.setPadding(dp(22),dp(20)+i.getSystemWindowInsetTop(),dp(22),dp(18)+i.getSystemWindowInsetBottom());
            return i;
        });
        TextView brand = label("✦   P H O E N I X",15,FIRE,true);
        root.addView(brand);
        status = label(linked ? "Conectando con tu PC…" : "CONEXIÓN PRIVADA",12,GRAY,true);
        root.addView(status);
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
            box.setPadding(0,dp(38),0,dp(24));
            box.addView(label("Tu conversación,\ntambién aquí.",32,INK,true));
            box.addView(label("Elige el QR de PHOENIX Desktop o pega la invitación. Comprueba la huella en ambos dispositivos antes de aceptar.",17,GRAY,false));
            field.setHint("Invitación privada");
            field.setInputType(0x81);
            Button qr = button("Leer imagen QR",true);
            qr.setOnClickListener(v -> startActivityForResult(new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT)
                .setType("image/*").addCategory(android.content.Intent.CATEGORY_OPENABLE).putExtra(android.content.Intent.EXTRA_LOCAL_ONLY,true),17));
            box.addView(qr);
            box.addView(label("O usa el código manual",13,GRAY,false));
            box.addView(field);
            box.addView(label("La invitación caduca en 60 segundos.",13,GRAY,false));
            box.addView(submit);
            TextView credits = label("Lector QR · ZXing · Licencia Apache 2.0",12,GRAY,false);
            credits.setOnClickListener(v -> {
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
            stop = button("Detener",false); Button forget = button("Desvincular",false);
            actions.addView(stop); actions.addView(new Space(this),dp(10),1); actions.addView(forget); root.addView(actions);
            scroll = new ScrollView(this);
            feed = new LinearLayout(this); feed.setOrientation(LinearLayout.VERTICAL);
            scroll.addView(feed); root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
            field.setHint("Escribe a PHOENIX…");
            access(false, false);
            root.addView(field); root.addView(submit);
            stop.setOnClickListener(v -> action("session.stop",null));
            submit.setOnClickListener(v -> {
                String text = field.getText().toString().trim();
                if (!text.isEmpty()) action("chat.send",text);
            });
            forget.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle("¿Eliminar la clave de este teléfono?")
                .setMessage("Revoca también el dispositivo en Desktop.").setNegativeButton("Cancelar",null)
                .setPositiveButton("Desvincular",(dialog,i) -> {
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
                        catch (Exception e) { ui.post(() -> { submit.setEnabled(true); notice("No se pudo vincular. Pide otra invitación."); }); }
                    });
                }).show();
        } catch (Exception e) { notice("Revisa la invitación de Desktop."); }
    }
    private void figure(JSONObject figure) {
        JSONArray labels = figure.optJSONArray("labels"), rows = figure.optJSONArray("rows");
        if (labels == null || rows == null || rows.length() == 0) return;
        feed.addView(label(figure.optString("title"),17,INK,true));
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
            if (bars && max>0 && i>=0) {
                FrameLayout track = new FrameLayout(this);
                track.setMinimumWidth(dp(125));
                View bar = new View(this);
                bar.setBackground(panel(FIRE,4));
                track.addView(bar,new FrameLayout.LayoutParams((int)(dp(125)*values.optDouble(1)/max),dp(11),Gravity.CENTER_VERTICAL));
                line.addView(track,new TableRow.LayoutParams(dp(125),-1));
            }
            table.addView(line);
        }
        pane.addView(table); feed.addView(pane);
    }
    private void access(boolean allowed, boolean running) {
        authorized = allowed;
        submit.setEnabled(allowed && !sending);
        stop.setEnabled(allowed && running);
        field.setEnabled(allowed);
        if (!allowed) {
            feed.removeAllViews();
            last = "";
            field.setText("");
        }
    }
    private void refresh() {
        ui.removeCallbacks(poll);
        if (!active || reading || !prefs.contains("target")) return;
        reading = true;
        int current = epoch;
        worker.execute(() -> {
            try {
                JSONObject reply = channel.request("session.read",null);
                JSONArray rows = reply.getJSONArray("messages");
                String state = reply.getString("status");
                ui.post(() -> {
                    reading = false;
                    if (!active || current != epoch) return;
                    access(true, state.equals("running"));
                    notice(state.equals("running") ? "En curso   ·   Puedes dar indicaciones" : "Conectado   ·   PC");
                    String next = rows.toString();
                    if (!next.equals(last)) {
                        last = next;
                        boolean tail = !scroll.canScrollVertically(1);
                        feed.removeAllViews();
                        for (int i=0;i<rows.length();i++) {
                            JSONObject row = rows.optJSONObject(i);
                            if (row == null) continue;
                            boolean mine = "user".equals(row.optString("role"));
                            boolean delivery = "delivery".equals(row.optString("role"));
                            feed.addView(label(delivery ? row.optString("title") : mine ? "Tú" : "PHOENIX",delivery ? 18 : 13,mine ? GRAY : FIRE,true));
                            TextView line = label(row.optString("text"),16,INK,false);
                            line.setTextIsSelectable(true); line.setLineSpacing(dp(3),1);
                            line.setBackground(panel(mine ? 0xfff7e9dc : Color.WHITE,16));
                            line.setPadding(dp(14),dp(12),dp(14),dp(12)); feed.addView(line);
                            JSONArray figures = row.optJSONArray("figures");
                            if (delivery && figures != null) {
                                for (int k=0; k<figures.length(); k++) figure(figures.optJSONObject(k));
                            }
                        }
                        if (tail) scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
                    }
                    ui.postDelayed(poll,1500);
                });
            } catch (Exception e) {
                ui.post(() -> {
                    reading = false;
                    if (!active || current != epoch) return;
                    access(false, false);
                    String suffix = "";
                    try { suffix = new JSONObject(prefs.getString("target","")).getString("deviceId").substring(0,8); }
                    catch (Exception ignored) { }
                    notice("Comprueba el acceso en el PC · " + suffix);
                    ui.postDelayed(poll,5000);
                });
            }
        });
    }
    private final Runnable poll = this::refresh;
    private void action(String kind,String text) {
        if (!authorized || sending) return;
        sending = true;
        submit.setEnabled(false);
        int current = epoch;
        worker.execute(() -> {
            try {
                channel.request(kind,text);
                ui.post(() -> {
                    if (current != epoch) return;
                    if (text != null && text.equals(field.getText().toString().trim())) field.setText("");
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
    @Override protected void onResume() { super.onResume(); active=true; refresh(); }
    @Override protected void onPause() { active=false; ui.removeCallbacks(poll); super.onPause(); }
    @Override protected void onDestroy() { epoch++; worker.shutdownNow(); super.onDestroy(); }
}
