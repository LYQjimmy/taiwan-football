"use client";

import { createContext, useContext, type ReactNode } from "react";

type SiteNavConfigValue = {
  newsNavEnabled: boolean;
};

const SiteNavConfigContext = createContext<SiteNavConfigValue>({
  newsNavEnabled: true,
});

export function SiteNavConfigProvider({
  newsNavEnabled,
  children,
}: {
  newsNavEnabled: boolean;
  children: ReactNode;
}) {
  return (
    <SiteNavConfigContext.Provider value={{ newsNavEnabled }}>
      {children}
    </SiteNavConfigContext.Provider>
  );
}

export function useNewsNavEnabled(): boolean {
  return useContext(SiteNavConfigContext).newsNavEnabled;
}
