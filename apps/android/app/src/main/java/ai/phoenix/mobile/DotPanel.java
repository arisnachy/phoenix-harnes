package ai.phoenix.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.text.InputType;
import android.view.View;
import android.widget.*;

/** Explicit handoff only. Never reads the clipboard, messages or account credentials. */
final class DotPanel {
    private static final String PREF="dotAddress";
    private final Activity host;
    private final SharedPreferences prefs;
    private final EditText composer;
    private final LinearLayout content;
    private AlertDialog panel;

    static void show(Activity host,SharedPreferences prefs,EditText composer){
        new DotPanel(host,prefs,composer).open();
    }
    private DotPanel(Activity activity,SharedPreferences settings,EditText field){
        host=activity;prefs=settings;composer=field;
        content=new LinearLayout(host);content.setOrientation(LinearLayout.VERTICAL);
        int p=Math.round(20*host.getResources().getDisplayMetrics().density);
        content.setPadding(p,p/2,p,0);
    }
    private void text(String value){
        TextView label=new TextView(host);label.setText(value);label.setTextSize(15);
        label.setTextColor(Color.rgb(55,47,44));label.setLineSpacing(4,1);content.addView(label);
    }
    private void action(String name, View.OnClickListener listener){
        Button button=new Button(host);button.setText(name);button.setAllCaps(false);
        button.setTextColor(Color.rgb(162,63,24));button.setOnClickListener(listener);
        content.addView(button);
    }
    private void open(){
        text(MobileLocale.text("Colaboración opcional. Elige a tu Dot en ChatGPT para hablar o llamar. Cerrar este panel no detiene tareas de Dot."));
        action(MobileLocale.text("Abrir ChatGPT"),v->{
            Intent app=host.getPackageManager().getLaunchIntentForPackage("com.openai.chatgpt");
            if(app==null){info(MobileLocale.text("Instala la aplicación oficial de ChatGPT para acceder a Dot."));return;}
            launch(app);
        });
        text(MobileLocale.text("Si tu Dot tiene correo, copia su dirección del perfil. Usa la cuenta de correo asociada a ChatGPT."));
        EditText address=new EditText(host);address.setHint(MobileLocale.text("Dirección de Dot"));
        address.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        address.setSingleLine(true);address.setText(prefs.getString(PREF,""));content.addView(address);
        CheckBox remember=new CheckBox(host);remember.setText(MobileLocale.text("Recordar dirección en este dispositivo"));
        remember.setChecked(prefs.contains(PREF));content.addView(remember);
        remember.setOnCheckedChangeListener((v,on)->{if(!on)prefs.edit().remove(PREF).apply();});
        action(MobileLocale.text("Revisar encargo por correo"),v->{
            String to=address.getText().toString().trim();
            if(!DotAddress.valid(to)){address.setError(MobileLocale.text("Usa la dirección oficial de dotmail.com"));return;}
            EditText draft=new EditText(host);draft.setHint(MobileLocale.text("Escribe el encargo para tu Dot"));
            draft.setMinLines(3);draft.setMaxLines(7);draft.setText(composer.getText().toString());
            AlertDialog review=new AlertDialog.Builder(host).setTitle(MobileLocale.text("Para ")+to)
                .setMessage(MobileLocale.text("Solo este texto pasará a la app de correo. Comprueba remitente y destinatario antes de enviar."))
                .setView(draft).setNegativeButton(MobileLocale.text("Cancelar"),null).setPositiveButton(MobileLocale.text("Abrir correo"),null).create();
            review.show();
            review.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(ok->{
                String body=draft.getText().toString().trim();
                if(body.isEmpty()||body.length()>4000){draft.setError(MobileLocale.text("Escribe entre 1 y 4000 caracteres"));return;}
                if(remember.isChecked())prefs.edit().putString(PREF,to).apply();
                Uri mail=Uri.parse("mailto:"+Uri.encode(to,"@")+"?subject=PHOENIX&body="+Uri.encode(body));
                review.dismiss();launch(new Intent(Intent.ACTION_SENDTO,mail));
            });
        });
        text(MobileLocale.text("La respuesta llega a tu correo. Puedes pegarla en el chat para revisarla con Finix."));
        ScrollView scroll=new ScrollView(host);scroll.addView(content);
        panel=new AlertDialog.Builder(host).setTitle(MobileLocale.text("Equipo · Dot de ChatGPT")).setView(scroll)
            .setNegativeButton(MobileLocale.text("Cerrar"),null).create();panel.show();
    }
    private void launch(Intent intent){
        try{host.startActivity(intent);panel.dismiss();}
        catch(RuntimeException unavailable){info(MobileLocale.text("No hay una aplicación disponible para esta acción."));}
    }
    private void info(String msg){Toast.makeText(host,msg,Toast.LENGTH_LONG).show();}
}
