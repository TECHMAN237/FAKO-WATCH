import * as Network from 'expo-network';
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

interface NetworkContextValue {
  /** True when the device reports a usable connection. Null while unknown. */
  isOnline: boolean | null;
  /** Developers can simulate offline mode from App Settings to test the queue. */
  simulateOffline: boolean;
  setSimulateOffline: (value: boolean) => void;
  /** Increments every time the app transitions from offline to online. */
  reconnectCount: number;
}

const NetworkContext = createContext<NetworkContextValue | null>(null);

export function NetworkProvider({ children }: { children: React.ReactNode }) {
  const state = Network.useNetworkState();
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [reconnectCount, setReconnectCount] = useState(0);
  const previous = useRef<boolean | null>(null);

  const deviceOnline: boolean | null =
    state.isConnected === undefined || state.isConnected === null
      ? null
      : Boolean(state.isConnected) && state.isInternetReachable !== false;

  const isOnline = simulateOffline ? false : deviceOnline;

  useEffect(() => {
    if (previous.current === false && isOnline === true) {
      setReconnectCount((c) => c + 1);
    }
    previous.current = isOnline;
  }, [isOnline]);

  const value = useMemo(
    () => ({ isOnline, simulateOffline, setSimulateOffline, reconnectCount }),
    [isOnline, simulateOffline, reconnectCount],
  );

  return <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>;
}

export function useNetwork(): NetworkContextValue {
  const ctx = useContext(NetworkContext);
  if (!ctx) throw new Error('useNetwork must be used inside NetworkProvider');
  return ctx;
}
