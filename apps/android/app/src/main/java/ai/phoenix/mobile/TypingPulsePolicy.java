package ai.phoenix.mobile;

/** Advisory presence is optional, short lived, and never delays a normal request for a long network timeout. */
final class TypingPulsePolicy {
    static final int CONNECT_TIMEOUT_MS=600,READ_TIMEOUT_MS=600;
    private static final long INTERVAL_MS=3000,MAX_AGE_MS=1500;
    private TypingPulsePolicy(){}
    static boolean offer(long now,long last,boolean eligible){
        return eligible&&now>=0&&(last<0||(now>=last&&now-last>=INTERVAL_MS));
    }
    static boolean fresh(long now,long observed){
        return observed>=0&&now>=observed&&now-observed<=MAX_AGE_MS;
    }
}
