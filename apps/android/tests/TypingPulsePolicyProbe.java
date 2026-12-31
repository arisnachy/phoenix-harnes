package ai.phoenix.mobile;

import java.lang.reflect.Method;

public final class TypingPulsePolicyProbe {
    private static boolean test(Method method,Object... args)throws Exception{
        return (Boolean)method.invoke(null,args);
    }
    public static void main(String[] args)throws Exception{
        Class<?> policy;
        try{policy=Class.forName("ai.phoenix.mobile.TypingPulsePolicy");}
        catch(ClassNotFoundException e){throw new AssertionError("Content-free typing requires a bounded presence policy",e);}
        Method offer=policy.getDeclaredMethod("offer",long.class,long.class,boolean.class);
        Method fresh=policy.getDeclaredMethod("fresh",long.class,long.class);
        if(!test(offer,0L,-1L,true))throw new AssertionError("first pulse");
        if(test(offer,2999L,0L,true)||!test(offer,3000L,0L,true))throw new AssertionError("throttle");
        if(test(offer,10000L,-1L,false)||test(offer,99L,100L,true))throw new AssertionError("inactive or clock reversal");
        if(!test(fresh,2500L,1000L)||test(fresh,2501L,1000L)||test(fresh,999L,1000L)||test(fresh,1L,-1L))throw new AssertionError("stale pulse discarded after queue or network-lock delay");
        int connect=policy.getDeclaredField("CONNECT_TIMEOUT_MS").getInt(null);
        int read=policy.getDeclaredField("READ_TIMEOUT_MS").getInt(null);
        if(connect<=0||read<=0||connect+read>1500)throw new AssertionError("advisory I/O must have a short budget");
        System.out.println("Typing presence: eligibility, initial zero clock, throttle, stale rejection and bounded I/O verified");
    }
}
