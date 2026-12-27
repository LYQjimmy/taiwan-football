import type { Metadata } from "next";
import { isPublicNewsNavEnabled } from "../db";
import {
  getRobotsMetadata,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_URL,
} from "../lib/seo";
import { SiteNavConfigProvider } from "./components/SiteNavConfig";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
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
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }],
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
  const newsNavEnabled = await isPublicNewsNavEnabled();
  return (
    <html lang="zh-Hant-TW">
      <body>
        <SiteNavConfigProvider newsNavEnabled={newsNavEnabled}>
          {children}
        </SiteNavConfigProvider>
      </body>
    </html>
  );
}
