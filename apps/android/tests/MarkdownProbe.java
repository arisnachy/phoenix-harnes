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
        });
        if(!copied.toString().equals(row.getString("text")))throw new AssertionError("Footer copied only part of the message");
        if(!MainActivity.messageBody(row).equals("Inicio\n\n**Fin**"))throw new AssertionError("Partial copy");
        if(bold<1||code<1||tables!=2||!value.contains("Diario")||!value.contains("Revisar fuente")||value.contains("**Correo")||value.contains("`gmail_send`")
            ||value.contains("ui_canvas")||!value.contains("Fuentes\n42")||!value.contains("Después")||!value.contains("ordinary"))
            throw new AssertionError("Markdown or native canvas regression");
        result.putString("stream","Footer icon click, full message, native canvas metrics, ordinary JSON, Markdown, table and inert HTML verified");
        finish(-1,result);
    }catch(Throwable ex){result.putString("stream","FAIL: "+ex);finish(0,result);}
 }
}
