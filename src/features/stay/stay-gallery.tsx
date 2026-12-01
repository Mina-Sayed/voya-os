"use client";

import Image from "next/image";
import { useState } from "react";
import styles from "./stay-search-pages.module.css";

export type StayGalleryImage = Readonly<{
  src: string;
  alt: string;
  title: string;
}>;

export function StayGallery({
  images,
  initialIndex = 0,
  illustrative = false,
}: Readonly<{
  images: readonly StayGalleryImage[];
  initialIndex?: number;
  illustrative?: boolean;
}>) {
  const safeInitialIndex = Math.min(Math.max(initialIndex, 0), images.length - 1);
  const [activeIndex, setActiveIndex] = useState(safeInitialIndex);
  const activeImage = images[activeIndex];

  if (!activeImage) return null;

  return (
    <div aria-label={illustrative ? "معرض الصور التوضيحية" : "معرض صور الإقامة"} className={styles.gallery} role="group">
      <figure className={styles.galleryFigure}>
        <div className={styles.galleryMainImage}>
          <Image
            alt={activeImage.alt}
            className={styles.galleryImage}
            fill
            preload={activeIndex === safeInitialIndex}
            unoptimized={!illustrative}
            sizes="(max-width: 900px) 92vw, 62vw"
            src={activeImage.src}
          />
          {illustrative ? <span className={styles.galleryDemoLabel}>صورة توضيحية</span> : null}
        </div>
        <figcaption aria-live="polite" className={styles.galleryCaption}>
          {activeImage.title}{illustrative ? " · صورة ضمن المعاينة فقط" : ""}
        </figcaption>
      </figure>
      {images.length > 1 ? <div aria-label={illustrative ? "اختيار صورة توضيحية" : "اختيار صورة للإقامة"} className={styles.galleryThumbs} role="group">
        {images.map((image, index) => (
          <button
            aria-label={illustrative ? `عرض صورة توضيحية: ${image.title}` : `عرض ${image.title}`}
            aria-pressed={activeIndex === index}
            className={`${styles.galleryThumb} ${activeIndex === index ? styles.galleryThumbActive : ""}`}
            key={image.src}
            onClick={() => setActiveIndex(index)}
            type="button"
          >
            <Image alt="" fill sizes="120px" src={image.src} unoptimized={!illustrative} />
          </button>
        ))}
      </div> : null}
    </div>
  );
}
