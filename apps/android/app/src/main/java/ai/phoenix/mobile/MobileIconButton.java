package ai.phoenix.mobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.widget.Button;

/** Vector icons follow the native display density; labels remain available to TalkBack. */
final class MobileIconButton extends Button {
    enum Glyph { SEND, MICROPHONE, MIC_MUTED, STOP, CALL, END_CALL }
    private Glyph glyph;
    private final int color;
    private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);

    MobileIconButton(Context context,Glyph glyph,int color) {
        super(context);
        this.glyph=glyph;this.color=color;
        setText("");setStateListAnimator(null);setPadding(0,0,0,0);
        setMinimumWidth(0);setMinWidth(0);setMinimumHeight(0);setMinHeight(0);
        setGravity(android.view.Gravity.CENTER);
    }
    void glyph(Glyph value) { glyph=value;invalidate(); }
    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float scale=Math.min(getWidth(),getHeight())/44f;
        canvas.save();
        canvas.translate(getWidth()/2f,getHeight()/2f);
        canvas.scale(scale,scale);
        paint.setColor(color);paint.setAlpha(isEnabled()?255:110);paint.setStrokeWidth(2.2f);
        paint.setStrokeCap(Paint.Cap.ROUND);paint.setStrokeJoin(Paint.Join.ROUND);
        paint.setStyle(Paint.Style.STROKE);
        switch(glyph) {
            case SEND:
                canvas.drawLine(0,9,0,-9,paint);
                Path arrow=new Path();arrow.moveTo(-7,-2);arrow.lineTo(0,-9);arrow.lineTo(7,-2);canvas.drawPath(arrow,paint);break;
            case MICROPHONE:
            case MIC_MUTED:
                canvas.drawRoundRect(new RectF(-4.5f,-11,4.5f,3),5,5,paint);
                canvas.drawArc(new RectF(-8,-9,8,9),0,180,false,paint);
                canvas.drawLine(0,9,0,12,paint); canvas.drawLine(-4,12,4,12,paint);if(glyph==Glyph.MIC_MUTED)canvas.drawLine(-12,12,12,-12,paint);break;
            case STOP:
                paint.setStyle(Paint.Style.FILL);canvas.drawRoundRect(new RectF(-7,-7,7,7),2,2,paint);break;
            case CALL:
            case END_CALL:
                Path phone=new Path();
                phone.moveTo(-10,-6);phone.cubicTo(-9,5,-3,11,7,11);phone.lineTo(10,7);phone.cubicTo(11,5,6,2,4,3);
                phone.lineTo(1,6);phone.cubicTo(-3,4,-5,2,-6,-2);phone.lineTo(-3,-5);
                phone.cubicTo(-2,-7,-6,-12,-8,-10);phone.close();
                if(glyph==Glyph.END_CALL)canvas.rotate(135);
                canvas.drawPath(phone,paint);break;
            default: break;
        }
        canvas.restore();
    }
}
