package ai.phoenix.mobile;

/** Distinguishes the explicit embedded route from previously paired legacy routes. Never downgrade. */
final class EmbeddedTargetPolicy {
    private EmbeddedTargetPolicy(){}
    private static int[] ipv4(String ip){
        if(ip==null)return null;
        String[] parts=ip.split("\\.",-1);
        if(parts.length!=4)return null;
        int[] value=new int[4];
        for(int i=0;i<4;i++){
            if(!parts[i].matches("0|[1-9][0-9]{0,2}"))return null;
            value[i]=Integer.parseInt(parts[i]);
            if(value[i]>255)return null;
        }
        return value;
    }
    static boolean overlay(String peer){
        int[] n=ipv4(peer);
        return n!=null&&n[0]==100&&n[1]>=64&&n[1]<=127;
    }
    private static boolean privateLan(String peer){
        int[] n=ipv4(peer);
        return n!=null&&(n[0]==10||n[0]==172&&n[1]>=16&&n[1]<=31||n[0]==192&&n[1]==168);
    }
    static boolean migration(String currentAddress,String currentTransport,String address,int port,String pin,boolean overlay,String transport,String offer){
        return (currentTransport==null||currentTransport.isEmpty())&&currentAddress!=null&&!currentAddress.equals(address)
            &&"embedded".equals(route(address,port,overlay,transport,true,true))&&pin!=null&&pin.matches("[a-f0-9]{64}")
            &&offer!=null&&offer.matches("[a-zA-Z0-9_-]{43}");
    }
    static String route(String peer,int port,boolean overlay,String transport,boolean enabled,boolean ready){
        if(transport==null||transport.isEmpty()){
            // Older stored targets omitted the overlay flag, but their
            // private address and certificate were verified at pairing.
            return (privateLan(peer)||overlay(peer))&&port>=1024&&port<=65535&&port!=3080?"legacy":"blocked";
        }
        if(!"embedded".equals(transport)||!overlay||!overlay(peer)||port!=29443)return "blocked";
        if(!enabled)return "disabled";
        return ready?"embedded":"waiting";
    }
}
