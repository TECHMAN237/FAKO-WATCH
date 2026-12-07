import AsyncStorage from '@react-native-async-storage/async-storage';

/** JSON-typed wrapper around AsyncStorage for non-sensitive preferences and caches. */
export const localStore = {
  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = await AsyncStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch (error) {
      console.warn(`[localStore] failed to read ${key}`, error);
      return null;
    }
  },
  async set<T>(key: string, value: T): Promise<void> {
    try {
      await AsyncStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn(`[localStore] failed to write ${key}`, error);
    }
  },
  async remove(key: string): Promise<void> {
    try {
      await AsyncStorage.removeItem(key);
    } catch (error) {
      console.warn(`[localStore] failed to remove ${key}`, error);
    }
  },
  async multiRemove(keys: string[]): Promise<void> {
    try {
      await AsyncStorage.multiRemove(keys);
    } catch (error) {
      console.warn('[localStore] failed to remove keys', error);
    }
  },
};
