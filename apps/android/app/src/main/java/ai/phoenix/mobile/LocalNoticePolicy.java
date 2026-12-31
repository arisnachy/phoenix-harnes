package ai.phoenix.mobile;

/** Independent sequence cursors: a completed reply may appear after a newer native notice. */
final class LocalNoticePolicy {
    static final int NOTICE=1, REPLY=2, DELIVERY=4;
    static final long MAX_SEQUENCE=9007199254740991L;
    enum Action { IGNORE, BASELINE, SEEN, ALERT }
    static final class Cursors {
        final long notice,reply,delivery;
        Cursors(long notice,long reply,long delivery){this.notice=notice;this.reply=reply;this.delivery=delivery;}
        boolean valid(){return validSequence(notice)&&validSequence(reply)&&validSequence(delivery);}
    }
    static final class Decision {
        final Action action;
        final long sequence;
        final Cursors next;
        Decision(Action action,long sequence,Cursors next){this.action=action;this.sequence=sequence;this.next=next;}
    }
    static final class Retry {
        final int seconds,rejections;final boolean paused;
        Retry(int seconds,int rejections,boolean paused){this.seconds=seconds;this.rejections=rejections;this.paused=paused;}
    }
    /** Refused access pauses fast polling; ordinary outages continue bounded automatic recovery. */
    static Retry retry(int seconds,int rejections,boolean failed,boolean rejected){
        if(!failed)return new Retry(5,0,false);
        int delay=Math.min(60,Math.max(5,Math.min(60,seconds))*2);
        int count=rejected?Math.min(3,Math.max(0,rejections)+1):0;
        return new Retry(delay,count,count>=3);
    }
    private LocalNoticePolicy(){}
    static boolean validSequence(long value){return value>=0&&value<=MAX_SEQUENCE;}
    /** Callers must commit a proposed ALERT only after successfully posting its notification. */
    static Decision decide(boolean enabled,boolean sameBinding,Cursors previous,Cursors latest,int visible,boolean canAlert){
        if(!enabled||latest==null||!latest.valid())return new Decision(Action.IGNORE,0,previous);
        if(!sameBinding||previous==null||!previous.valid())return new Decision(Action.BASELINE,0,latest);
        long n=Math.max(previous.notice,latest.notice),r=Math.max(previous.reply,latest.reply),d=Math.max(previous.delivery,latest.delivery);
        long seenN=(visible&NOTICE)!=0?n:previous.notice;
        long seenR=(visible&REPLY)!=0?r:previous.reply;
        long seenD=(visible&DELIVERY)!=0?d:previous.delivery;
        long sequence=Math.max(n>seenN?n:0,Math.max(r>seenR?r:0,d>seenD?d:0));
        if(canAlert&&sequence>0)return new Decision(Action.ALERT,sequence,new Cursors(n,r,d));
        if(seenN>previous.notice||seenR>previous.reply||seenD>previous.delivery)
            return new Decision(Action.SEEN,0,new Cursors(seenN,seenR,seenD));
        return new Decision(Action.IGNORE,0,previous);
    }
}
