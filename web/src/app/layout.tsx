import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-swiss",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="antialiased selection:bg-[#176B53]/15 selection:text-[#141413]">
        {children}
      </body>
    </html>
  );
}

export const metadata: Metadata = {
  title: "REACHLINE · NH-75 Shiradi Ghat Thermal Reach Triage",
  description:
    "Real-time active-duty thermal reach triage for heavy commercial vehicles climbing NH-75 Shiradi Ghat. Configure 2026 (Condense x Bosch MPS).",
};
