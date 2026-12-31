package ai.phoenix.mobile;

import java.lang.reflect.*;

public final class LocalNoticePolicyProbe {
    private static Class<?> cursors, policy;
    private static Constructor<?> make;
    private static Method decide;
    private static Object value(long n,long r,long d)throws Exception{return make.newInstance(n,r,d);}
    private static void check(boolean enabled,boolean same,Object previous,Object latest,int seen,boolean alert,
        String action,long seq,long n,long r,long d)throws Exception{
        Object result=decide.invoke(null,enabled,same,previous,latest,seen,alert);
        Class<?> resultType=result.getClass();
        String actual=resultType.getDeclaredField("action").get(result).toString();
        long actualSeq=resultType.getDeclaredField("sequence").getLong(result);
        if(!action.equals(actual)||actualSeq!=seq)throw new AssertionError(action+"/"+seq+" != "+actual+"/"+actualSeq);
        Object next=resultType.getDeclaredField("next").get(result);
        long a=cursors.getDeclaredField("notice").getLong(next),b=cursors.getDeclaredField("reply").getLong(next),c=cursors.getDeclaredField("delivery").getLong(next);
        if(a!=n||b!=r||c!=d)throw new AssertionError("Unexpected cursor advance: "+a+","+b+","+c);
    }
    private static void retry(Method method,int seconds,int denied,boolean failed,boolean rejected,int delay,int count,boolean pause)throws Exception{
        Object result=method.invoke(null,seconds,denied,failed,rejected);
        Class<?> type=result.getClass();
        if(type.getDeclaredField("seconds").getInt(result)!=delay||type.getDeclaredField("rejections").getInt(result)!=count||
            type.getDeclaredField("paused").getBoolean(result)!=pause)throw new AssertionError("Unexpected private notification recovery policy");
    }
    public static void main(String[] args)throws Exception{
        try{policy=Class.forName("ai.phoenix.mobile.LocalNoticePolicy");}
        catch(ClassNotFoundException missing){throw new AssertionError("Private background notifications need separate durable cursors",missing);}
        cursors=Class.forName("ai.phoenix.mobile.LocalNoticePolicy$Cursors");
        make=cursors.getDeclaredConstructor(long.class,long.class,long.class);
        decide=policy.getDeclaredMethod("decide",boolean.class,boolean.class,cursors,cursors,int.class,boolean.class);
        Object zero=value(0,0,0),prior=value(100,12,20);
        check(false,true,prior,value(101,14,21),0,true,"IGNORE",0,100,12,20);
        check(true,false,prior,value(10,11,12),7,true,"BASELINE",0,10,11,12);
        check(true,true,null,value(10,11,12),0,true,"BASELINE",0,10,11,12);
        check(true,true,prior,value(99,10,19),0,true,"IGNORE",0,100,12,20);
        check(true,true,prior,value(100,14,20),0,true,"ALERT",14,100,14,20);
        check(true,true,prior,value(101,14,21),0,true,"ALERT",101,101,14,21);
        check(true,true,prior,value(101,14,21),2,false,"SEEN",0,100,14,20);
        check(true,true,prior,value(101,14,21),0,false,"IGNORE",0,100,12,20);
        check(true,true,prior,value(100,12,20),0,true,"IGNORE",0,100,12,20);
        check(true,true,prior,value(-1,14,21),0,true,"IGNORE",0,100,12,20);
        check(true,true,zero,value(1,9007199254740992L,1),0,true,"IGNORE",0,0,0,0);
        check(true,true,prior,value(90,15,18),2,false,"SEEN",0,100,15,20);
        check(true,true,prior,value(101,14,21),7,true,"SEEN",0,101,14,21);
        Method retry=policy.getDeclaredMethod("retry",int.class,int.class,boolean.class,boolean.class);
        retry(retry,5,0,true,true,10,1,false);
        retry(retry,10,1,true,true,20,2,false);
        retry(retry,20,2,true,true,40,3,true);
        retry(retry,40,2,true,false,60,0,false);
        retry(retry,60,0,true,false,60,0,false);
        retry(retry,20,2,false,false,5,0,false);
        System.out.println("Verified: independent cursors, no replay, visible acknowledgement and bounded rejection recovery.");
    }
}
