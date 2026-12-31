package ai.phoenix.mobile;

import java.lang.reflect.Method;

public final class NativeNoticePolicyProbe {
    private static String decide(Method m,boolean enabled,boolean same,long previous,long latest,boolean visible)throws Exception{
        return m.invoke(null,enabled,same,previous,latest,visible).toString();
    }
    private static void expect(String expected,String actual){
        if(!expected.equals(actual))throw new AssertionError("Expected "+expected+" but got "+actual);
    }
    public static void main(String[] args)throws Exception{
        Class<?> policy;
        try{policy=Class.forName("ai.phoenix.mobile.NativeNoticePolicy");}
        catch(ClassNotFoundException e){throw new AssertionError("Persistent native notices require a binding-scoped cursor policy",e);}
        Method decide=policy.getDeclaredMethod("decide",boolean.class,boolean.class,long.class,long.class,boolean.class);
        expect("IGNORE",decide(decide,false,true,12,13,false));
        expect("BASELINE",decide(decide,true,false,99,12,false));
        expect("BASELINE",decide(decide,true,true,-1,0,false));
        expect("IGNORE",decide(decide,true,true,12,-1,false));
        expect("IGNORE",decide(decide,true,true,12,9007199254740992L,false));
        expect("IGNORE",decide(decide,true,true,12,12,false));
        expect("IGNORE",decide(decide,true,true,12,9,false));
        expect("SEEN",decide(decide,true,true,12,13,true));
        expect("ALERT",decide(decide,true,true,12,13,false));
        expect("IGNORE",decide(decide,true,true,13,13,false));
        expect("BASELINE",decide(decide,true,false,13,14,true));
        Method dismiss=policy.getDeclaredMethod("shouldDismiss",boolean.class,boolean.class,long.class,long.class,boolean.class);
        if(!Boolean.TRUE.equals(dismiss.invoke(null,true,true,13L,13L,true)))throw new AssertionError("seen notified card must be dismissed");
        for(Object[] denied:new Object[][]{{false,true,13L,13L,true},{true,false,13L,13L,true},
            {true,true,13L,13L,false},{true,true,13L,12L,true},{true,true,0L,0L,true}})
            if(Boolean.TRUE.equals(dismiss.invoke(null,denied)))throw new AssertionError("Unrelated card dismissal");
        System.out.println("Verified native notice cursor: opt-in, binding, no replay, foreground and monotonic background delivery.");
    }
}