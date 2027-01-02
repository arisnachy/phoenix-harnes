package ai.phoenix.mobile;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.*;
import android.text.method.LinkMovementMethod;
import android.view.Gravity;
import android.view.View;
import android.widget.*;
import org.commonmark.Extension;
import org.commonmark.node.*;
import org.commonmark.parser.Parser;
import org.commonmark.ext.gfm.tables.*;
import org.commonmark.ext.gfm.strikethrough.*;
import java.util.Arrays;
import org.json.*;

/** Native CommonMark/GFM renderer. No WebView, remote image fetch, HTML execution or scripts. */
final class MobileMarkdown {
    private static final int INK=0xff302820,FIRE=0xffad4528,MUTED=0xff706861;
    private static final Parser PARSER=Parser.builder().extensions(Arrays.<Extension>asList(TablesExtension.create(),StrikethroughExtension.create())).build();
    private final Context context;
    private MobileMarkdown(Context context){this.context=context;}
    static View render(Context context,String markdown){
        MobileMarkdown m=new MobileMarkdown(context);LinearLayout box=m.column();
        if(markdown.isEmpty())return box;
        if(markdown.length()>200000){box.addView(m.text(markdown,15));return box;}
        try{m.blocks(PARSER.parse(markdown),box,0);}catch(RuntimeException ex){box.removeAllViews();box.addView(m.text(markdown,15));}
        return box;
    }
    private int dp(int n){return Math.round(n*context.getResources().getDisplayMetrics().density);}
    private LinearLayout column(){LinearLayout box=new LinearLayout(context);box.setOrientation(LinearLayout.VERTICAL);return box;}
    private GradientDrawable background(int color,int border,int radius){GradientDrawable bg=new GradientDrawable();bg.setColor(color);bg.setCornerRadius(dp(radius));if(border!=0)bg.setStroke(dp(1),border);return bg;}
    private TextView text(CharSequence text,int size){TextView v=new TextView(context);v.setText(text);v.setTextSize(size);v.setTextColor(INK);v.setLineSpacing(dp(3),1);v.setTextIsSelectable(true);v.setPadding(0,dp(4),0,dp(4));if(text instanceof Spanned&&((Spanned)text).getSpans(0,text.length(),URLSpan.class).length>0)v.setMovementMethod(LinkMovementMethod.getInstance());return v;}
    private void blocks(Node parent,LinearLayout box,int depth){
        if(depth>18)return;
        for(Node n=parent.getFirstChild();n!=null;n=n.getNext())block(n,box,depth);
    }
    private void block(Node n,LinearLayout box,int depth){
        if(n instanceof Heading){SpannableStringBuilder s=inline(n);span(s,new StyleSpan(Typeface.BOLD),0);TextView v=text(s,Math.max(16,23-((Heading)n).getLevel()*2));v.setPadding(0,dp(9),0,dp(4));box.addView(v);}
        else if(n instanceof Paragraph){
            CharSequence value=inline(n);
            if(!canvas(value.toString(),box))box.addView(text(value,15));
        }
        else if(n instanceof TableBlock){table(n,box);}
        else if(n instanceof FencedCodeBlock){code(((FencedCodeBlock)n).getLiteral(),box);}
        else if(n instanceof IndentedCodeBlock){code(((IndentedCodeBlock)n).getLiteral(),box);}
        else if(n instanceof HtmlBlock){box.addView(text(((HtmlBlock)n).getLiteral(),14));} // literal, never executed
        else if(n instanceof ThematicBreak){View line=new View(context);line.setBackgroundColor(0xffded7cd);LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(1));p.setMargins(0,dp(8),0,dp(8));box.addView(line,p);}
        else if(n instanceof BlockQuote){LinearLayout quote=column();quote.setBackground(background(0xfff7f1e9,0xffe5d7c8,8));quote.setPadding(dp(12),dp(4),dp(8),dp(4));blocks(n,quote,depth+1);box.addView(quote);}
        else if(n instanceof ListBlock){int i=n instanceof OrderedList?((OrderedList)n).getStartNumber():1;for(Node item=n.getFirstChild();item!=null;item=item.getNext()){
            LinearLayout row=new LinearLayout(context);row.setGravity(Gravity.TOP);TextView marker=text(n instanceof OrderedList?Integer.toString(i++)+".":"\u2022",15);marker.setTextColor(FIRE);row.addView(marker,new LinearLayout.LayoutParams(dp(26),-2));LinearLayout content=column();blocks(item,content,depth+1);row.addView(content,new LinearLayout.LayoutParams(0,-2,1));box.addView(row);}}
        else if(n.getFirstChild()!=null){blocks(n,box,depth+1);}
    }
    // Render only the declarative read-only subset. Never execute model actions or retrieve URLs.
    private boolean canvas(String raw,LinearLayout parent){
        if(raw.length()>160000 || !raw.contains("\"ui_canvas\"") || !raw.trim().startsWith("{"))return false;
        try{
            JSONTokener tokener=new JSONTokener(raw);
            JSONObject root=new JSONObject(tokener);
            if(tokener.nextClean()!=0 || !"ui_canvas".equals(root.opt("component")) || !Integer.valueOf(1).equals(root.opt("version")))return false;
            JSONObject props=root.getJSONObject("props");
            LinearLayout card=column();
            card.setPadding(dp(12),dp(10),dp(12),dp(12));
            card.setBackground(background(0xfffff7ef,0xffecdacc,16));
            TextView title=text(props.getString("title"),17);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            card.addView(title);
            if(props.has("subtitle"))card.addView(text(props.optString("subtitle"),14));
            try{nodes(props.getJSONArray("children"),card,0,new int[]{160},false);}
            catch(JSONException incomplete){card.addView(text(MobileLocale.text("Ver en Desktop"),13));}
            parent.addView(card,new LinearLayout.LayoutParams(-1,-2));
            return true;
        }catch(JSONException|IllegalArgumentException invalid){return false;}
        catch(StackOverflowError tooDeep){return false;}
    }
    private void nodes(JSONArray children,LinearLayout container,int depth,int[] remaining,boolean grid)throws JSONException{
        if(depth>6 || children.length()==0 || children.length()>remaining[0])throw new JSONException("Canvas limit");
        LinearLayout row=null;
        for(int i=0;i<children.length();i++){
            if(--remaining[0]<0)throw new JSONException("Canvas limit");
            JSONObject node=children.getJSONObject(i);
            String type=node.getString("type");
            LinearLayout item=column();
            try{switch(type){
                case "group":
                    nodes(node.getJSONArray("children"),item,depth+1,remaining,"grid".equals(node.optString("layout")));
                    break;
                case "metric": case "entity":
                    item.setBackground(background(0xffffffff,0xfff1dfd2,12));
                    item.setPadding(dp(10),dp(8),dp(10),dp(8));
                    TextView label=text(node.getString(type.equals("metric")?"label":"name"),13);
                    label.setTextColor(MUTED);
                    item.addView(label);
                    if(node.has("subtitle"))item.addView(text(node.getString("subtitle"),13));
                    if(type.equals("metric")||node.has("value")){
                        String number=node.getString("value");
                        TextView value=text(number,number.length()>10?16:22);
                        value.setTextColor(FIRE);
                        value.setTypeface(Typeface.DEFAULT_BOLD);
                        item.addView(value);
                    }
                    if(node.has("detail"))item.addView(text(node.getString("detail"),13));
                    if(node.has("badge"))item.addView(text(node.getString("badge"),13));
                    if(node.has("source"))item.addView(text(node.getString("source"),12));
                    break;
                case "divider":
                    View line=new View(context);line.setBackgroundColor(0xffecdacc);item.addView(line,-1,dp(1));break;
                case "text": case "heading": case "caption": case "badge": case "alert":
                    if(node.has("title"))item.addView(text(node.getString("title"),16));
                    TextView body=text(node.optString("text",node.optString("message")),type.equals("caption")?13:15);
                    if(type.equals("heading"))body.setTypeface(Typeface.DEFAULT_BOLD);
                    if(type.equals("badge"))body.setTextColor(FIRE);
                    item.addView(body);break;
                case "progress":
                    item.addView(text(node.optString("label")+"  "+node.optString("value")+" / "+node.optString("max","100"),14));
                    ProgressBar bar=new ProgressBar(context,null,android.R.attr.progressBarStyleHorizontal);
                    bar.setMax(1000);
                    bar.setProgress((int)Math.round(1000*Math.max(0,Math.min(1,node.optDouble("value",0)/Math.max(.001,node.optDouble("max",100))))));
                    item.addView(bar,-1,-2);break;
                case "table":
                    JSONArray columns=node.optJSONArray("columns"),rows=node.optJSONArray("rows");
                    if(columns==null||rows==null||columns.length()>12||rows.length()>120)throw new JSONException("table");
                    HorizontalScrollView scroll=new HorizontalScrollView(context);
                    TableLayout table=new TableLayout(context);
                    for(int r=-1;r<rows.length();r++){
                        JSONArray values=r<0?columns:rows.optJSONArray(r);
                        if(values==null)continue;
                        android.widget.TableRow tr=new android.widget.TableRow(context);
                        for(int c=0;c<columns.length();c++){
                            TextView cell=text(values.optString(c),14);
                            cell.setMaxWidth(dp(220));cell.setPadding(dp(9),dp(7),dp(9),dp(7));
                            cell.setBackgroundColor(r<0?0xfff5dfcf:r%2==0?0xffffffff:0xfffff9f3);
                            tr.addView(cell);
                        }
                        table.addView(tr);
                    }
                    if(columns.length()<=2){table.setStretchAllColumns(true);table.setShrinkAllColumns(true);item.addView(table,-1,-2);}
                    else{scroll.addView(table);item.addView(scroll,-1,-2);}
                    break;
                case "chart": case "forecast_chart": case "timeline": case "tabs":
                    if(node.has("title"))item.addView(text(node.optString("title"),16));
                    JSONArray list=node.optJSONArray(type.equals("timeline")?"items":type.equals("tabs")?"tabs":"points");
                    if(list==null||list.length()>remaining[0])throw new JSONException("series");
                    remaining[0]-=list.length();
                    for(int j=0;j<list.length();j++){
                        JSONObject point=list.optJSONObject(j);
                        if(point==null)continue;
                        StringBuilder summary=new StringBuilder();
                        for(String key:new String[]{"date","title","label","value","observed","forecast","lower","upper","description"}){
                            if(!point.has(key)||point.isNull(key))continue;
                            if(summary.length()>0)summary.append("  ·  ");
                            if(type.equals("forecast_chart")&&!key.equals("label"))summary.append(key).append(" ");
                            summary.append(point.optString(key));
                        }
                        item.addView(text(summary.toString(),14));
                        if(type.equals("tabs"))nodes(point.getJSONArray("children"),item,depth+1,remaining,false);
                    }
                    break;
                default:
                    String fallback=node.optString("label",node.optString("alt",node.optString("title",node.optString("name",""))));
                    if(!fallback.isEmpty())item.addView(text(fallback,14));
                    if(node.has("value"))item.addView(text(node.optString("value"),14));
                    if(node.has("children"))nodes(node.getJSONArray("children"),item,depth+1,remaining,false);
                    if(item.getChildCount()==0)item.addView(text(MobileLocale.text("Ver en Desktop"),13));
                    break;
            }
            }catch(JSONException badItem){item.addView(text(MobileLocale.text("Ver en Desktop"),13));}
            boolean pair=grid && type.equals("metric") && context.getResources().getConfiguration().screenWidthDp>=360
                && context.getResources().getConfiguration().fontScale<=1.2f;
            if(!pair || row==null){
                row=new LinearLayout(context);row.setOrientation(LinearLayout.HORIZONTAL);
                container.addView(row,-1,-2);
            }
            LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(0,-2,1);
            params.setMargins(dp(2),dp(3),dp(2),dp(3));
            row.addView(item,params);
            if(!pair || row.getChildCount()==2)row=null;
        }
    }
    private void code(String content,LinearLayout box){if(canvas(content,box))return;TextView v=text(content,13);v.setTypeface(Typeface.MONOSPACE);v.setTextColor(INK);v.setPadding(dp(10),dp(8),dp(10),dp(8));v.setBackground(background(0xfff3eee8,0xffe3d9cd,8));v.setHorizontallyScrolling(true);HorizontalScrollView sc=new HorizontalScrollView(context);sc.setFillViewport(true);sc.addView(v,new HorizontalScrollView.LayoutParams(-2,-2));box.addView(sc,new LinearLayout.LayoutParams(-1,-2));}
    private void table(Node node,LinearLayout box){
        HorizontalScrollView sc=new HorizontalScrollView(context);sc.setFillViewport(true);TableLayout table=new TableLayout(context);table.setBackground(background(0xffe2d9cd,0xffe2d9cd,8));
        int rows=0;
        for(Node section=node.getFirstChild();section!=null;section=section.getNext())for(Node r=section.getFirstChild();r!=null;r=r.getNext())if(r instanceof org.commonmark.ext.gfm.tables.TableRow){
            android.widget.TableRow row=new android.widget.TableRow(context);row.setGravity(Gravity.TOP);boolean header=section instanceof TableHead;
            for(Node c=r.getFirstChild();c!=null;c=c.getNext())if(c instanceof TableCell){SpannableStringBuilder s=inline(c);if(header)span(s,new StyleSpan(Typeface.BOLD),0);TextView cell=text(s,14);cell.setMinWidth(dp(86));cell.setMaxWidth(dp(260));cell.setPadding(dp(10),dp(8),dp(10),dp(8));cell.setBackgroundColor(header?0xfff3e3d4:rows%2==0?0xfffaf8f4:0xffffffff);android.widget.TableRow.LayoutParams p=new android.widget.TableRow.LayoutParams(-2,-1);p.setMargins(dp(1),dp(1),0,0);row.addView(cell,p);}
            table.addView(row,new TableLayout.LayoutParams(-2,-2));rows++;
        }
        if(table.getChildCount()>0&&((android.widget.TableRow)table.getChildAt(0)).getChildCount()<=2){
            table.setStretchAllColumns(true);table.setShrinkAllColumns(true);box.addView(table,-1,-2);return;
        }
        sc.addView(table,new HorizontalScrollView.LayoutParams(-2,-2));box.addView(sc,new LinearLayout.LayoutParams(-1,-2));
    }
    private SpannableStringBuilder inline(Node parent){SpannableStringBuilder s=new SpannableStringBuilder();for(Node n=parent.getFirstChild();n!=null;n=n.getNext())append(n,s,0);return s;}
    private static void span(SpannableStringBuilder s,Object style,int start){if(s.length()>start)s.setSpan(style,start,s.length(),Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);}
    private void append(Node n,SpannableStringBuilder s,int depth){
        if(depth>32)return;int start=s.length();
        if(n instanceof Text)s.append(((Text)n).getLiteral());
        else if(n instanceof SoftLineBreak)s.append(' ');
        else if(n instanceof HardLineBreak)s.append('\n');
        else if(n instanceof Code){s.append(((Code)n).getLiteral());span(s,new TypefaceSpan("monospace"),start);span(s,new BackgroundColorSpan(0xffeee7df),start);}
        else if(n instanceof HtmlInline)s.append(((HtmlInline)n).getLiteral());
        else if(n instanceof Image){s.append("[Imagen: ");for(Node c=n.getFirstChild();c!=null;c=c.getNext())append(c,s,depth+1);s.append(']');}
        else{for(Node c=n.getFirstChild();c!=null;c=c.getNext())append(c,s,depth+1);
            if(n instanceof StrongEmphasis)span(s,new StyleSpan(Typeface.BOLD),start);
            else if(n instanceof Emphasis)span(s,new StyleSpan(Typeface.ITALIC),start);
            else if(n instanceof Strikethrough)span(s,new StrikethroughSpan(),start);
            else if(n instanceof Link){String url=((Link)n).getDestination();try{java.net.URI uri=new java.net.URI(url);if(("https".equalsIgnoreCase(uri.getScheme())||"http".equalsIgnoreCase(uri.getScheme()))&&uri.getHost()!=null){span(s,new URLSpan(url),start);span(s,new ForegroundColorSpan(FIRE),start);}}catch(Exception ignored){}}
        }
    }
}