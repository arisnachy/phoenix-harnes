package ai.phoenix.mobile;

final class DotAddress {
    static boolean valid(String value){
        if(value==null||value.length()>254||value.contains(".."))return false;
        return value.matches("(?i)[a-z0-9_+-][a-z0-9._+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.])*dotmail[.]com")
            && !value.contains(".@");
    }
}
