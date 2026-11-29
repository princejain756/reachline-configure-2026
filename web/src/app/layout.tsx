import type { Metadata } from "next";
import "./globals.css";

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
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
