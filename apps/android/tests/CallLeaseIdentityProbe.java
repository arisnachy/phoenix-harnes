package ai.phoenix.mobile;
public final class CallLeaseIdentityProbe {
    public static void main(String[] args) {
        CallLeaseIdentity old = new CallLeaseIdentity("target-a");
        if(!old.permits("target-a",false)||old.permits("target-b",false))throw new AssertionError("immutable target");
        old.close();
        if(old.permits("target-a",false)||!old.permits("target-a",true)||old.permits("target-b",true))throw new AssertionError("only same-target end survives closing");
        CallLeaseIdentity fresh = new CallLeaseIdentity("target-a");
        if(old.id.equals(fresh.id)||!fresh.permits("target-a",false))throw new AssertionError("fresh generation");
        System.out.println("Call lease: immutable binding, distinct generation, safe closing verified");
    }
}