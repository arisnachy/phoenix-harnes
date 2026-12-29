package ai.phoenix.mobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.os.SystemClock;
import android.view.View;

/** A compact live activity indicator; animates only while visible. */
final class TypingDots extends View {
    private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
    private final int color;
    TypingDots(Context context,int color){super(context);this.color=color;setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);}
    @Override protected void onDraw(Canvas canvas){
        super.onDraw(canvas);
        float scale=getResources().getDisplayMetrics().density;
        float center=getHeight()/2f, radius=3.8f*scale;
        long now=SystemClock.uptimeMillis();
        for(int i=0;i<3;i++){
            double phase=(now-i*150)/850.0*Math.PI*2;
            paint.setColor(color);paint.setAlpha(85+(int)(170*(1+Math.sin(phase))/2));
            canvas.drawCircle((9+i*15)*scale,center,radius,paint);
        }
        if(isShown())postInvalidateOnAnimation();
    }
}