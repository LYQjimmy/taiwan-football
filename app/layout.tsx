import type { Metadata, Viewport } from "next";
import { isPublicGuidesNavEnabled, isPublicNewsNavEnabled } from "../db";
import {
  getRobotsMetadata,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_URL,
} from "../lib/seo";
import { PwaRegister } from "./components/PwaRegister";
import { SiteNavConfigProvider } from "./components/SiteNavConfig";
import "./globals.css";

export const viewport: Viewport = {
  themeColor: "#0b2019",
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "台灣足球人",
    statusBarStyle: "default",
  },
  title: {
    default: SITE_NAME,
    template: `%s｜${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  robots: getRobotsMetadata(),
  verification: {
    google: "arfLr26sXfT41sYNU1FdqoBIzWJoTW51WZ2cPBgMY-A",
  },
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/pwa-icon.svg", type: "image/svg+xml" },
    ],
  },
  formatDetection: {
    address: false,
    email: false,
    telephone: false,
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [newsNavEnabled, guidesNavEnabled] = await Promise.all([
    isPublicNewsNavEnabled(),
    isPublicGuidesNavEnabled(),
  ]);
  return (
    <html lang="zh-Hant-TW">
      <body>
        <SiteNavConfigProvider
          newsNavEnabled={newsNavEnabled}
          guidesNavEnabled={guidesNavEnabled}
        >
          <PwaRegister />
          {children}
        </SiteNavConfigProvider>
      </body>
    </html>
  );
}
