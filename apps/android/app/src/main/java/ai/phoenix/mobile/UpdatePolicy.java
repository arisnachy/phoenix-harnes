package ai.phoenix.mobile;

/** Only immutable releases in the official repository with a newer Android version are accepted. */
final class UpdatePolicy {
    static final String MANIFEST="https://raw.githubusercontent.com/arisnachy/phoenix-harnes/stable/packages/interaction/mobile-access/runtime/runtime-v1.json";
    static final String SIGNER="601fbb51b7e49cc1ce4c2e0a6c05af58da933aecfa424410c061c72ee64b67a6";
    static final long MAX_BYTES=32L*1024*1024;
    private UpdatePolicy(){}
    static int versionCode(String version,int explicit){
        if(explicit>0)return explicit;
        if(version==null||!version.matches("0\\.[1-9][0-9]{0,5}"))throw new IllegalArgumentException("version");
        return Integer.parseInt(version.substring(2));
    }
    static String download(String commit){
        if(commit==null||!commit.matches("[a-f0-9]{40}"))throw new IllegalArgumentException("commit");
        return "https://raw.githubusercontent.com/arisnachy/phoenix-harnes/"+commit+"/packages/interaction/mobile-access/runtime/PHOENIX-Mobile.apk";
    }
    static boolean digest(String v){return v!=null&&v.matches("[a-f0-9]{64}");}
    static boolean newer(long current,long candidate){return candidate>current&&candidate<=2147483647L;}
}
