package ai.phoenix.mobile;

import android.content.Context;
import android.graphics.*;
import android.view.View;
import org.json.*;

/** Draws bounded numeric display data only; the companion table retains each exact value. */
final class MobileChartView extends View {
    private final JSONArray labels,rows;
    private final String kind;
    private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
    private final int[] colors={0xffad4528,0xff17736b,0xff494fa1,0xff834470,0xff395773,0xff795710};
    private final float density;
    MobileChartView(Context context,JSONObject figure){
        super(context);labels=figure.optJSONArray("labels");rows=figure.optJSONArray("rows");kind=figure.optString("chartType","");
        density=getResources().getDisplayMetrics().density;setContentDescription(MobileLocale.text("Gráfica de datos: ")+figure.optString("title"));
    }
    private float d(float v){return v*density;}
    static boolean supports(String kind){return java.util.Arrays.asList("bar","line","area","scatter","pie","donut","candlestick").contains(kind);}
    private void text(Canvas c,String value,float x,float y,int color,float size){paint.setColor(color);paint.setStyle(Paint.Style.FILL);paint.setTextSize(d(size));c.drawText(value,x,y,paint);}
    @Override protected void onDraw(Canvas c){
        super.onDraw(c);if(labels==null||rows==null||rows.length()==0||labels.length()<2)return;
        int n=rows.length(),series=labels.length()-1;
        float left=d(43),right=getWidth()-d(12),top=d(12),bottom=getHeight()-d(47);if(right<=left||bottom<=top)return;
        if(kind.equals("pie")||kind.equals("donut")){
            double sum=0;for(int i=0;i<n;i++)sum+=Math.max(0,rows.optJSONArray(i).optDouble(1,0));if(sum<=0)return;
            float radius=Math.min((right-left)/2,(bottom-top)/2),cx=getWidth()/2f,cy=(top+bottom)/2;RectF circle=new RectF(cx-radius,cy-radius,cx+radius,cy+radius);float angle=-90;
            for(int i=0;i<n;i++){float sweep=(float)(360*Math.max(0,rows.optJSONArray(i).optDouble(1,0))/sum);paint.setColor(colors[i%colors.length]);paint.setStyle(Paint.Style.FILL);c.drawArc(circle,angle,sweep,true,paint);angle+=sweep;}
            if(kind.equals("donut")){paint.setColor(Color.WHITE);c.drawCircle(cx,cy,radius*.53f,paint);}return;
        }
        double min=0,max=0;for(int i=0;i<n;i++){JSONArray row=rows.optJSONArray(i);for(int j=1;j<=series;j++){double v=row.optDouble(j,Double.NaN);if(Double.isFinite(v)){min=Math.min(min,v);max=Math.max(max,v);}}}if(max==min)max=min+1;
        final double low=min,span=max-min;final float h=bottom-top,w=right-left;
        double xMin=Double.POSITIVE_INFINITY,xMax=Double.NEGATIVE_INFINITY;boolean numeric=kind.equals("scatter");
        if(numeric)for(int i=0;i<n;i++){double x=rows.optJSONArray(i).optDouble(0,Double.NaN);if(!Double.isFinite(x)){numeric=false;break;}xMin=Math.min(xMin,x);xMax=Math.max(xMax,x);}
        if(numeric&&xMin==xMax)numeric=false;
        for(int tick=0;tick<=4;tick++){float y=bottom-h*tick/4f;paint.setColor(0xffe3ddd4);paint.setStrokeWidth(d(1));c.drawLine(left,y,right,y,paint);text(c,String.format(java.util.Locale.US,"%.3g",min+span*tick/4),d(2),y+d(4),0xff706861,10);}
        float baseline=(float)(bottom-h*(0-low)/span),step=w/Math.max(n,1);
        for(int j=1;j<=series;j++){paint.setColor(colors[(j-1)%colors.length]);paint.setStrokeWidth(d(2));Path path=new Path();float firstX=0,lastX=0;boolean first=true;
            for(int i=0;i<n;i++){double value=rows.optJSONArray(i).optDouble(j,Double.NaN);if(!Double.isFinite(value))continue;float x=numeric?(float)(left+w*(rows.optJSONArray(i).optDouble(0)-xMin)/(xMax-xMin)):left+step*(i+.5f),y=(float)(bottom-h*(value-low)/span);
                if(kind.equals("bar")){float bw=Math.max(d(1),step*.72f/series),bx=x-step*.36f+bw*(j-1);paint.setStyle(Paint.Style.FILL);c.drawRect(bx,Math.min(y,baseline),bx+bw*.9f,Math.max(y,baseline),paint);}
                else if(kind.equals("scatter")){paint.setStyle(Paint.Style.FILL);c.drawCircle(x,y,d(3),paint);}
                else if(!kind.equals("candlestick")){if(first){path.moveTo(x,y);firstX=x;first=false;}else path.lineTo(x,y);lastX=x;paint.setStyle(Paint.Style.FILL);c.drawCircle(x,y,d(2.5f),paint);}
            }
            if(kind.equals("line")||kind.equals("area")){if(kind.equals("area")&&!first){Path fill=new Path(path);fill.lineTo(lastX,baseline);fill.lineTo(firstX,baseline);fill.close();paint.setAlpha(50);paint.setStyle(Paint.Style.FILL);c.drawPath(fill,paint);paint.setAlpha(255);}paint.setStyle(Paint.Style.STROKE);c.drawPath(path,paint);paint.setStyle(Paint.Style.FILL);}
        }
        if(kind.equals("candlestick")&&series==4)for(int i=0;i<n;i++){JSONArray r=rows.optJSONArray(i);double open=r.optDouble(1),high=r.optDouble(2),lowValue=r.optDouble(3),close=r.optDouble(4);float x=left+step*(i+.5f);paint.setColor(close>=open?colors[1]:colors[0]);paint.setStrokeWidth(d(1));float hi=(float)(bottom-h*(high-low)/span),lo=(float)(bottom-h*(lowValue-low)/span),a=(float)(bottom-h*(open-low)/span),b=(float)(bottom-h*(close-low)/span);c.drawLine(x,hi,x,lo,paint);c.drawRect(x-step*.24f,Math.min(a,b),x+step*.24f,Math.max(a,b)+d(1),paint);}
        int skip=Math.max(1,(n+4)/5);for(int i=0;i<n;i+=skip){String v=rows.optJSONArray(i).optString(0);if(v.length()>11)v=v.substring(0,10)+"…";text(c,v,(numeric?(float)(left+w*(rows.optJSONArray(i).optDouble(0)-xMin)/(xMax-xMin)):left+step*(i+.5f))-d(10),bottom+d(15),0xff706861,10);}
        if(!kind.equals("candlestick")){float lx=left;for(int j=1;j<=series;j++){String v=labels.optString(j);if(v.length()>16)v=v.substring(0,15)+"…";if(lx+d(30)>right)break;text(c,v,lx,bottom+d(34),colors[(j-1)%colors.length],10);lx+=paint.measureText(v)+d(10);}}
    }
}
