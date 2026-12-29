package ai.phoenix.mobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.View;

/** Lightweight decorative backdrop for the existing local Finix stage. */
final class WelcomeOrbit extends View {
    private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
    WelcomeOrbit(Context c){super(c);setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);}
    @Override protected void onDraw(Canvas canvas){
        float w=getWidth(),h=getHeight();
        canvas.translate(w/2,h/2);
        paint.setColor(0x70fffdf5);canvas.drawCircle(0,0,h*.44f,paint);
        paint.setStyle(Paint.Style.STROKE);paint.setStrokeWidth(getResources().getDisplayMetrics().density);
        paint.setColor(0xaafffff9);
        canvas.save();canvas.rotate(-14);
        for(int i=0;i<3;i++){
            float x=w*(.38f+.11f*i),y=h*(.33f+.12f*i);
            canvas.drawOval(-x,-y,x,y,paint);
        }
        canvas.restore();paint.setStyle(Paint.Style.FILL);
        paint.setColor(0xffc24218);canvas.drawCircle(-w*.34f,h*.19f,h*.021f,paint);
        canvas.drawCircle(w*.34f,-h*.18f,h*.016f,paint);
        paint.setColor(0xfffffff5);canvas.drawCircle(w*.32f,h*.2f,h*.032f,paint);
        canvas.drawCircle(-w*.3f,-h*.24f,h*.026f,paint);
    }
}
