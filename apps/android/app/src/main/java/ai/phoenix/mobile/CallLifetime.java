package ai.phoenix.mobile;

/** Main-thread lifetime of a single foreground call; independent of its view. */
final class CallLifetime {
    private enum Phase { STOPPED, STARTING, ACTIVE }
    private Phase phase=Phase.STOPPED;
    private int generation;
    private boolean viewAttached;
    int begin(){if(phase==Phase.STOPPED){generation++;phase=Phase.STARTING;}return generation;}
    boolean connected(int token){if(phase!=Phase.STARTING||!current(token))return false;phase=Phase.ACTIVE;return true;}
    void end(){if(phase!=Phase.STOPPED){phase=Phase.STOPPED;generation++;}}
    boolean current(int token){return running()&&generation==token;}
    int token(){return generation;}
    boolean running(){return phase!=Phase.STOPPED;}
    boolean starting(){return phase==Phase.STARTING;}
    boolean active(){return phase==Phase.ACTIVE;}
    void attachView(){viewAttached=true;}
    void detachView(){viewAttached=false;}
    boolean hasView(){return viewAttached;}
}