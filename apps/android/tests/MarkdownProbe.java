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
 @Override public void onStart(){Bundle result=new Bundle();try{runOnMainSync(()->inspect(MobileMarkdown.render(getTargetContext(),"## Informe\n\n**Correo enviado** con `gmail_send`.\n\n- Uno\n- Dos\n\n| Nombre | Valor |\n| --- | --- |\n| A | 12 |\n\n<script>alert(1)</script>")));if(bold<1||code<1||tables!=1||text.toString().contains("**Correo")||text.toString().contains("`gmail_send`"))throw new AssertionError("Markdown rendered as raw text or table absent");result.putString("stream","Markdown bold, inline code, native table and inert HTML verified");finish(-1,result);}catch(Throwable ex){result.putString("stream","FAIL: "+ex);finish(0,result);}}
}