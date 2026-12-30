package ai.phoenix.mobile;
public final class CallLifetimeProbe {
    public static void main(String[] args) {
        CallLifetime life=new CallLifetime();
        if(life.running())throw new AssertionError("never start from UI bind or process recreation");
        int first=life.begin();
        if(!life.starting()||life.begin()!=first)throw new AssertionError("one active start");
        if(!life.connected(first)||!life.active())throw new AssertionError("connect matching call");
        life.attachView();life.detachView();life.detachView(); if(life.hasView())throw new AssertionError("detached view");
        if(!life.active()||!life.current(first))throw new AssertionError("app switch and recreation must not hang up");
        life.attachView();
        if(!life.active()||!life.current(first)||!life.hasView())throw new AssertionError("rebind same call");
        life.end();
        if(life.running()||life.connected(first))throw new AssertionError("explicit hangup invalidates delayed callbacks");
        int second=life.begin();
        if(second==first||life.current(first)||!life.connected(second))throw new AssertionError("new call generation");
        life.end();
        if(life.running())throw new AssertionError("ended service cannot capture");
        System.out.println("Call lifecycle: independent of view, one call, stale callbacks and explicit hangup verified");
    }
}