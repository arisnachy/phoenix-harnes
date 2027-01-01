package ai.phoenix.mobile;

public final class EmbeddedTargetPolicyProbe{
    static void expect(String actual,String expected){if(!expected.equals(actual))throw new AssertionError("Expected "+expected+" but was "+actual);}
    public static void main(String[] args){
        expect(EmbeddedTargetPolicy.route("192.168.0.5",29443,false,"",false,false),"legacy");
        expect(EmbeddedTargetPolicy.route("100.64.1.1",29443,true,"",false,false),"legacy");
        expect(EmbeddedTargetPolicy.route("100.64.1.1",29443,true,"embedded",true,true),"embedded");
        expect(EmbeddedTargetPolicy.route("100.64.1.1",29443,true,"embedded",true,false),"waiting");
        expect(EmbeddedTargetPolicy.route("100.64.1.1",29443,true,"embedded",false,false),"disabled");
        expect(EmbeddedTargetPolicy.route("192.168.0.5",29443,false,"embedded",true,true),"blocked");
        expect(EmbeddedTargetPolicy.route("100.64.1.1",29443,false,"embedded",true,true),"blocked");
        expect(EmbeddedTargetPolicy.route("100.128.0.1",29443,true,"embedded",true,true),"blocked");
        expect(EmbeddedTargetPolicy.route("100.64.1.1",3080,true,"embedded",true,true),"blocked");
        expect(EmbeddedTargetPolicy.route("100.064.1.1",29443,true,"embedded",true,true),"blocked");
        expect(EmbeddedTargetPolicy.route("100.64.1.1",29443,true,"other",true,true),"blocked");
        String pin=new String(new char[64]).replace((char)0,'b'),offer=new String(new char[43]).replace((char)0,'a');
        if(!EmbeddedTargetPolicy.migration("100.64.1.1","","100.64.1.2",29443,pin,true,"embedded",offer))throw new AssertionError("Valid migration rejected");
        if(EmbeddedTargetPolicy.migration("100.64.1.1","","100.64.1.1",29443,pin,true,"embedded",offer))throw new AssertionError("Identical route");
        if(EmbeddedTargetPolicy.migration("100.64.1.1","embedded","100.64.1.2",29443,pin,true,"embedded",offer))throw new AssertionError("Already migrated");
        if(EmbeddedTargetPolicy.migration("100.64.1.1","","8.8.8.8",29443,pin,true,"embedded",offer))throw new AssertionError("Public route");
        if(EmbeddedTargetPolicy.migration("100.64.1.1","","100.64.1.2",3080,pin,true,"embedded",offer))throw new AssertionError("Host port");
        if(EmbeddedTargetPolicy.migration("100.64.1.1","","100.64.1.2",29443,"wrong",true,"embedded",offer))throw new AssertionError("Invalid pin");
        if(EmbeddedTargetPolicy.migration("100.64.1.1","","100.64.1.2",29443,pin,true,"embedded","wrong"))throw new AssertionError("Invalid offer");
        System.out.println("PASS: legacy links retained; embedded route requires private address, explicit opt-in, live engine, fixed port; no downgrade");
    }
}
