package ai.phoenix.mobile;
import android.app.Instrumentation;
import android.os.Bundle;
import android.text.Spanned;
import android.text.style.StyleSpan;
import android.text.style.TypefaceSpan;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import android.widget.TableLayout;
public final class MarkdownProbe extends Instrumentation{
 @Override public void onCreate(Bundle args){super.onCreate(args);start();}
 private int bold,code,tables;private StringBuilder text=new StringBuilder();
 private void inspect(View view){if(view instanceof TextView){CharSequence value=((TextView)view).getText();text.append(value).append('\n');if(value instanceof Spanned){Spanned s=(Spanned)value;bold+=s.getSpans(0,s.length(),StyleSpan.class).length;code+=s.getSpans(0,s.length(),TypefaceSpan.class).length;}}if(view instanceof TableLayout)tables++;if(view instanceof ViewGroup){ViewGroup g=(ViewGroup)view;for(int i=0;i<g.getChildCount();i++)inspect(g.getChildAt(i));}}
 @Override public void onStart(){
    Bundle result=new Bundle();
    try{
        runOnMainSync(()->{
            inspect(MobileMarkdown.render(getTargetContext(),"## Informe\n\n**Correo enviado** con `gmail_send`.\n\n- Uno\n- Dos\n\n| Nombre | Valor |\n| --- | --- |\n| A | 12 |\n\n<script>alert(1)</script>"));
            String json="{\"component\":\"ui_canvas\",\"version\":1,\"props\":{\"title\":\"Prueba del buscador\",\"children\":["
              +"{\"type\":\"group\",\"layout\":\"grid\",\"children\":[{\"type\":\"metric\",\"label\":\"Fuentes\",\"value\":\"42\"},{\"type\":\"custom\"},{\"type\":\"alert\",\"message\":\"Revisar fuente\"},{\"type\":\"table\",\"columns\":[\"Fuente\"],\"rows\":[[\"Diario\"]]}]}]}}";
            inspect(MobileMarkdown.render(getTargetContext(),"Antes\n\n```json\n"+json+"\n```\n\nDespués"));
            inspect(MobileMarkdown.render(getTargetContext(),"```json\n{\"ordinary\":true}\n```"));
        });
        String value=text.toString();
        org.json.JSONObject row=new org.json.JSONObject().put("text","Inicio\n\n**Fin**");
        StringBuilder copied=new StringBuilder();
        runOnMainSync(()->{
            android.widget.LinearLayout feed=new android.widget.LinearLayout(getTargetContext());
            feed.setOrientation(android.widget.LinearLayout.VERTICAL);
            feed.addView(MobileMarkdown.render(getTargetContext(),row.optString("text")));
            MainActivity.appendCopyFooter(feed,row,false,copied::append);
            View last=feed.getChildAt(feed.getChildCount()-1);
            if(!(last instanceof android.widget.ImageButton)||((android.widget.LinearLayout.LayoutParams)last.getLayoutParams()).gravity!=android.view.Gravity.START)
                throw new AssertionError("Missing bottom-left copy icon");
            last.layout(0,0,144,144);
            last.draw(new android.graphics.Canvas(android.graphics.Bitmap.createBitmap(144,144,android.graphics.Bitmap.Config.ARGB_8888)));
            last.performClick();
            StringBuilder full=new StringBuilder();
            View mixed=MobileMarkdown.render(getTargetContext(),"Inicio\n\n- Primer elemento\n- Segundo elemento\n\n| Fuente | Estado |\n|---|---|\n| Ejemplo | Confirmado |\n\nFin");
            MainActivity.collectVisible(mixed,full,null,new int[2]);
            if(!full.toString().contains("Primer elemento")||!full.toString().contains("Confirmado"))throw new AssertionError("Missing content");
            TextView body=new TextView(getTargetContext());
            body.setLayoutParams(new android.view.ViewGroup.LayoutParams(320,100));body.setTextIsSelectable(true);
            body.setText(full,TextView.BufferType.SPANNABLE);
            body.measure(View.MeasureSpec.makeMeasureSpec(320,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(100,View.MeasureSpec.EXACTLY));
            body.layout(0,0,320,100);
            int middle=full.indexOf("Segundo");
            android.text.Selection.setSelection((android.text.Spannable)body.getText(),middle,middle+3);
            for(int i=0;i<24;i++)MainActivity.extendSelection(body,true);
            for(int i=0;i<24;i++)MainActivity.extendSelection(body,false);
            if(body.getSelectionStart()!=0||body.getSelectionEnd()!=full.length()||body.getScrollY()<=0)
                throw new AssertionError("Selection did not scroll through the complete response");
        });
        if(!copied.toString().equals(row.getString("text")))throw new AssertionError("Footer copied only part of the message");
        if(!MainActivity.messageBody(row).equals("Inicio\n\n**Fin**"))throw new AssertionError("Partial copy");
        if(bold<1||code<1||tables!=2||!value.contains("Diario")||!value.contains("Revisar fuente")||value.contains("**Correo")||value.contains("`gmail_send`")
            ||value.contains("ui_canvas")||!value.contains("Fuentes\n42")||!value.contains("Después")||!value.contains("ordinary"))
            throw new AssertionError("Markdown or native canvas regression");
        result.putString("stream","Two-way selection, scroll, footer icon click, full message, native canvas metrics, ordinary JSON, Markdown, table and inert HTML verified");
        finish(-1,result);
    }catch(Throwable ex){result.putString("stream","FAIL: "+ex);finish(0,result);}
 }
}
