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
        System.out.println("PASS: legacy links retained; embedded route requires private address, explicit opt-in, live engine, fixed port; no downgrade");
    }
}
