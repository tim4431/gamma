// A strip of cards over the library's listing: Recently viewed (`strip`
// "recent") and Pinned ("pinned"), of `items` ({kind, id, key, stamp, page?,
// snap?}), drawn from `library` as the listing's are (LibraryItems.jsx
// libraryItem). No arrows: the wheel pans it sideways, a finger swipes it.
import { useWheelPan } from "../shared/ui/wheelPan";
import { useItemKeys } from "./itemKeys.js";
import { libraryItem } from "./LibraryItems.jsx";

export default function CardStrip({ library, items, strip, label, className, guide }) {
  const track = useWheelPan();
  const { stop, groupProps } = useItemKeys({ library, items, cards: true, strip });
  return (
    <div className={`carouselRow ${className}`} data-guide={guide}>
      <div className="carouselLabel">{label}</div>
      <div className="carouselTrack" ref={track} aria-label={label} {...groupProps}>
        {items.map((item) => libraryItem(library, item, {
          itemKey: item.key, card: true, strip, stamp: item.stamp, snap: item.snap, tabbable: item.key === stop,
        }))}
      </div>
    </div>
  );
}
