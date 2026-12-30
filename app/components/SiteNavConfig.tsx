"use client";

import { createContext, useContext, type ReactNode } from "react";

type SiteNavConfigValue = {
  newsNavEnabled: boolean;
  guidesNavEnabled: boolean;
};

const SiteNavConfigContext = createContext<SiteNavConfigValue>({
  newsNavEnabled: true,
  guidesNavEnabled: false,
});

export function SiteNavConfigProvider({
  newsNavEnabled,
  guidesNavEnabled = false,
  children,
}: {
  newsNavEnabled: boolean;
  guidesNavEnabled?: boolean;
  children: ReactNode;
}) {
  return (
    <SiteNavConfigContext.Provider value={{ newsNavEnabled, guidesNavEnabled }}>
      {children}
    </SiteNavConfigContext.Provider>
  );
}

export function useNewsNavEnabled(): boolean {
  return useContext(SiteNavConfigContext).newsNavEnabled;
}

export function useGuidesNavEnabled(): boolean {
  return useContext(SiteNavConfigContext).guidesNavEnabled;
}
