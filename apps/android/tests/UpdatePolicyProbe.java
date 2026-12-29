package ai.phoenix.mobile;
public final class UpdatePolicyProbe {
    public static void main(String[] args){
        if(UpdatePolicy.versionCode("0.10",0)!=10||UpdatePolicy.newer(10,9)||UpdatePolicy.newer(10,10)||!UpdatePolicy.newer(9,10))throw new AssertionError("monotonic version");
        String commit="0123456789abcdef0123456789abcdef01234567";
        if(!UpdatePolicy.download(commit).contains("/"+commit+"/packages/")||!UpdatePolicy.MANIFEST.contains("/stable/"))throw new AssertionError("immutable release");
        for(String invalid:new String[]{"main","stable","https://bad.example","../abc","a"})try{UpdatePolicy.download(invalid);throw new AssertionError("accepted arbitrary origin");}catch(IllegalArgumentException expected){}
        if(UpdatePolicy.digest("bad")||!UpdatePolicy.digest(UpdatePolicy.SIGNER))throw new AssertionError("digest format");
        System.out.println("Stable updater policy verified: monotonic version, immutable origin, digest format");
    }
}
