import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Secure storage for session tokens. Falls back to memory on web where SecureStore is unavailable.
 */
const memoryFallback = new Map<string, string>();
const isNative = Platform.OS !== 'web';

export const secureStore = {
  async get(key: string): Promise<string | null> {
    try {
      if (!isNative) return memoryFallback.get(key) ?? null;
      return await SecureStore.getItemAsync(key);
    } catch (error) {
      console.warn(`[secureStore] failed to read ${key}`, error);
      return null;
    }
  },
  async set(key: string, value: string): Promise<void> {
    try {
      if (!isNative) {
        memoryFallback.set(key, value);
        return;
      }
      await SecureStore.setItemAsync(key, value);
    } catch (error) {
      console.warn(`[secureStore] failed to write ${key}`, error);
    }
  },
  async remove(key: string): Promise<void> {
    try {
      if (!isNative) {
        memoryFallback.delete(key);
        return;
      }
      await SecureStore.deleteItemAsync(key);
    } catch (error) {
      console.warn(`[secureStore] failed to remove ${key}`, error);
    }
  },
};
