package ai.phoenix.mobile;
import java.util.Locale;
public final class MobileLocaleProbe {
    private static void equal(String a,String b){if(!a.equals(b))throw new AssertionError(a+" != "+b);}
    public static void main(String[] args){
        MobileLocale.select("en"); equal(MobileLocale.text("Nueva conversación"),"New conversation");
        equal(MobileLocale.text("Tienes una respuesta en PHOENIX."),"You have a reply in PHOENIX.");
        equal(MobileLocale.text("Llamada conectada"),"Call connected");
        MobileLocale.select("zh"); equal(MobileLocale.text("Nueva conversación"),"新会话");
        equal(MobileLocale.text("Tienes una respuesta en PHOENIX."),"你有一条 PHOENIX 回复。");
        equal(MobileLocale.text("Llamada conectada"),"通话已连接");
        MobileLocale.select("es"); equal(MobileLocale.text("Nueva conversación"),"Nueva conversación");
        equal(MobileLocale.text("Tienes una respuesta en PHOENIX."),"Tienes una respuesta en PHOENIX.");
        equal(MobileLocale.text("Llamada conectada"),"Llamada conectada");
        equal(MobileLocale.text("Texto original enviado por un usuario"),"Texto original enviado por un usuario");
        Locale.setDefault(Locale.CHINESE); MobileLocale.select(null); equal(MobileLocale.language(),"zh");
        Locale.setDefault(Locale.FRENCH); MobileLocale.select("invalid"); equal(MobileLocale.language(),"en");
        if(MobileLocale.valid("EN")||MobileLocale.valid("fr")||!MobileLocale.valid("es"))throw new AssertionError("allowlist");
        System.out.println("MOBILE_LOCALE_PROBE_OK");
    }
}
