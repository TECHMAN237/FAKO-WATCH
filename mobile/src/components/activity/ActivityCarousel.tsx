import { Image, ImageSource } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, FlatList, NativeScrollEvent, NativeSyntheticEvent, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

interface ViewableItem {
  index?: number | null;
  isViewable: boolean;
  item: CarouselSlide;
}
import { colors, radius, spacing } from '@/theme';

export interface CarouselSlide {
  id: string;
  image: ImageSource;
  caption?: string;
}

interface ActivityCarouselProps {
  slides: CarouselSlide[];
  intervalMs?: number;
  height?: number;
}

/**
 * Three-image hero carousel: auto-advances every 3 s, swipeable, pauses when the screen is not
 * focused or the app is in the background. Pagination dots sit in the bottom-left corner.
 */
export function ActivityCarousel({ slides, intervalMs = 3000, height = 220 }: ActivityCarouselProps) {
  const { width: windowWidth } = useWindowDimensions();
  const width = windowWidth - spacing.xl * 2;
  const listRef = useRef<FlatList<CarouselSlide>>(null);
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);
  const isFocused = useIsFocused();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [userInteracting, setUserInteracting] = useState(false);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAppActive(s === 'active'));
    return () => sub.remove();
  }, []);

  const goTo = useCallback(
    (next: number) => {
      if (slides.length === 0) return;
      const target = ((next % slides.length) + slides.length) % slides.length;
      listRef.current?.scrollToOffset({ offset: target * width, animated: true });
      indexRef.current = target;
      setIndex(target);
    },
    [slides.length, width],
  );

  // Auto-advance only while visible, foregrounded and not being dragged.
  useEffect(() => {
    if (!isFocused || !appActive || userInteracting || slides.length < 2) return;
    const timer = setInterval(() => goTo(indexRef.current + 1), intervalMs);
    return () => clearInterval(timer);
  }, [isFocused, appActive, userInteracting, slides.length, intervalMs, goTo]);

  const onMomentumEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(e.nativeEvent.contentOffset.x / width);
    indexRef.current = next;
    setIndex(next);
    setUserInteracting(false);
  };

  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewableItem[] }) => {
    const first = viewableItems[0];
    if (first && typeof first.index === 'number') {
      indexRef.current = first.index;
      setIndex(first.index);
    }
  }).current;

  return (
    <View style={[styles.container, { height, width }]}>
      <FlatList
        ref={listRef}
        data={slides}
        keyExtractor={(s) => s.id}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        bounces={false}
        onScrollBeginDrag={() => setUserInteracting(true)}
        onMomentumScrollEnd={onMomentumEnd}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        renderItem={({ item }) => (
          <View style={{ width, height }}>
            <Image source={item.image} style={StyleSheet.absoluteFill} contentFit="cover" transition={300} cachePolicy="memory-disk" />
            <LinearGradient colors={['transparent', 'rgba(0,0,0,0.45)']} style={styles.gradient} />
            {item.caption ? <Text style={styles.caption}>{item.caption}</Text> : null}
          </View>
        )}
      />
      <View style={styles.dots} pointerEvents="none">
        {slides.map((s, i) => (
          <View key={s.id} style={[styles.dot, i === index ? styles.dotActive : styles.dotIdle]} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.border },
  gradient: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 90 },
  caption: { position: 'absolute', right: spacing.md, bottom: spacing.md, color: colors.white, fontSize: 12, fontWeight: '600', opacity: 0.9 },
  dots: { position: 'absolute', left: spacing.md, bottom: spacing.md, flexDirection: 'row', alignItems: 'center' },
  dot: { height: 7, borderRadius: 4, marginRight: 6 },
  dotActive: { width: 18, backgroundColor: colors.primary },
  dotIdle: { width: 7, backgroundColor: 'rgba(255,255,255,0.85)' },
});
