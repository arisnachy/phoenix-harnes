package ai.phoenix.mobile;

/** Native events only: never infer a notice from assistant text. */
final class NativeNoticePolicy {
    enum Decision { IGNORE, BASELINE, SEEN, ALERT }
    private NativeNoticePolicy(){}
    static Decision decide(boolean enabled,boolean sameBinding,long previous,long latest,boolean visible){
        if(!enabled||latest<0||latest>9007199254740991L)return Decision.IGNORE;
        if(!sameBinding||previous<0)return Decision.BASELINE;
        if(latest<=previous)return Decision.IGNORE;
        return visible?Decision.SEEN:Decision.ALERT;
    }
    static boolean shouldDismiss(boolean enabled,boolean sameBinding,long previous,long latest,boolean shown){
        return enabled&&sameBinding&&shown&&latest>0&&latest<=9007199254740991L&&previous==latest;
    }
}
