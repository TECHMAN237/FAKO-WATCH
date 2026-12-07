/**
 * Central registry of image assets so screens never reference file paths directly.
 * Photo credits are listed in assets/images/CREDITS.md.
 */
export const IMAGES = {
  mountainSunset: require('../assets/images/mountain-sunset.jpg'),
  mountainSummit: require('../assets/images/mountain-summit.jpg'),
  mountainTrail: require('../assets/images/mountain-trail.jpg'),
  mountainSlopes: require('../assets/images/mountain-slopes.jpg'),
  villageRoad: require('../assets/images/village-road.jpg'),
  bueaStreet: require('../assets/images/buea-street.jpg'),
  grassland: require('../assets/images/grassland.jpg'),
  station: require('../assets/images/station.jpg'),
  phoneHand: require('../assets/images/phone-hand.jpg'),
} as const;
