package ai.phoenix.mobile;

public final class DotAddressProbe {
    public static void main(String[] args){
        for(String address:new String[]{"bob@dotmail.com","team@dept.dotmail.com"})
            if(!DotAddress.valid(address))throw new AssertionError(address);
        for(String address:new String[]{"x@dotmail.com.bad","x@otherdotmail.com","x@dotmail.com?bcc=x","x@dotmail.com,y@dotmail.com","bad%0a@dotmail.com","x@.dotmail.com","x@dotmail.com\n"})
            if(DotAddress.valid(address))throw new AssertionError(address);
    }
}
