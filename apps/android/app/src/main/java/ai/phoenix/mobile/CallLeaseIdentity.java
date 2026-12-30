package ai.phoenix.mobile;

import java.util.UUID;

/** A call never borrows a later pairing or conversation. */
final class CallLeaseIdentity {
    final String id = UUID.randomUUID().toString();
    private final String target;
    private volatile boolean closed;
    CallLeaseIdentity(String target) {
        if(target==null||target.isEmpty())throw new IllegalArgumentException("No pairing");
        this.target=target;
    }
    void close(){closed=true;}
    boolean permits(String actual,boolean ending){return target.equals(actual)&&(!closed||ending);}
}