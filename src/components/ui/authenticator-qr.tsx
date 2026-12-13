import { QRCodeSVG } from "qrcode.react";

export function AuthenticatorQr({ uri }: { uri: string }) {
  return <QRCodeSVG value={uri} title="QR Code para o aplicativo autenticador" role="img"
    className="authenticator-qr" size={184} marginSize={4} fgColor="#102625" bgColor="#ffffff" />;
}
