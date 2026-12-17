'use client';

import React, { useState, useMemo } from 'react';
import { useLanguage } from '../context/LanguageContext';

export interface CoffeeItemData {
  id: number;
  name: string;
  category_slug: string;
  price: number;
  description: string;
  origin?: string;
  altitude?: string;
  roast_level?: string;
  tasting_notes?: string;
  rating: number;
  image_url: string;
  is_signature: boolean;
  is_popular?: boolean;
  is_new?: boolean;
  popularity_count?: number;
  is_daily_special?: boolean;
  is_available_now?: boolean;
  available_from?: string | null;
  available_until?: string | null;
  dietary_tags?: string[];
  allergens?: string[];
}

interface MenuSectionProps {
  coffees: CoffeeItemData[];
  onAddToCart: (item: CoffeeItemData, temperature: string, milk: string) => void;
}

const CATEGORIES = [
  { slug: 'all', name: 'All Offerings', icon: 'restaurant_menu' },
  { slug: 'micro-lot-coffee', name: 'Micro-Lot Coffee', icon: 'local_cafe' },
  { slug: 'espresso-infusions', name: 'Espresso', icon: 'coffee' },
  { slug: 'premium-tea', name: 'Premium Tea', icon: 'emoji_food_beverage' },
  { slug: 'artisanal-burgers', name: 'Artisanal Burgers', icon: 'lunch_dining' },
  { slug: 'wood-fired-pizza', name: 'Wood-Fired Pizza', icon: 'local_pizza' },
  { slug: 'shawarma-wraps', name: 'Shawarma & Wraps', icon: 'kebab_dining' },
  { slug: 'fast-food', name: 'Fast Food', icon: 'fastfood' },
  { slug: 'bakery-pastry', name: 'Bakery & Pastry', icon: 'bakery_dining' },
  { slug: 'cold-drinks-beverages', name: 'Soft Drinks & Water', icon: 'emoji_food_beverage' },
];

export default function MenuSection({ coffees, onAddToCart }: MenuSectionProps) {
  const { t, tItem, tItemDescription, language } = useLanguage();
  const [activeCategory, setActiveCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'featured' | 'popular' | 'price_asc' | 'price_desc' | 'newest'>('featured');
  const [selectedOptions, setSelectedOptions] = useState<{ [key: number]: { temp: string; milk: string } }>({});

  const handleTempChange = (id: number, temp: string) => {
    setSelectedOptions(prev => ({
      ...prev,
      [id]: { temp, milk: prev[id]?.milk || 'Oat Silk (Barista)' }
    }));
  };

  const handleMilkChange = (id: number, milk: string) => {
    setSelectedOptions(prev => ({
      ...prev,
      [id]: { temp: prev[id]?.temp || 'Hot', milk }
    }));
  };

  // Only keep categories that actually have items (plus 'all')
  const availableCategorySlugs = new Set(coffees.map(c => c.category_slug));
  const visibleCategories = CATEGORIES.filter(c => c.slug === 'all' || availableCategorySlugs.has(c.slug));

  const filteredItems = coffees
    .filter(item => {
      const matchesCategory = activeCategory === 'all' || item.category_slug === activeCategory;
      const query = searchQuery.toLowerCase().trim();
      const matchesSearch = !query || 
        item.name.toLowerCase().includes(query) ||
        item.description.toLowerCase().includes(query) ||
        item.category_slug.toLowerCase().includes(query) ||
        (item.tasting_notes && item.tasting_notes.toLowerCase().includes(query)) ||
        (item.origin && item.origin.toLowerCase().includes(query));
      return matchesCategory && matchesSearch;
    })
    .sort((a, b) => {
      if (sortBy === 'price_asc') return Number(a.price) - Number(b.price);
      if (sortBy === 'price_desc') return Number(b.price) - Number(a.price);
      if (sortBy === 'popular') {
        const sA = (a.is_popular ? 1000 : 0) + (a.popularity_count ?? 0) + (a.is_signature ? 10 : 0);
        const sB = (b.is_popular ? 1000 : 0) + (b.popularity_count ?? 0) + (b.is_signature ? 10 : 0);
        return sB - sA;
      }
      if (sortBy === 'newest') {
        const nA = a.is_new ? 1 : 0;
        const nB = b.is_new ? 1 : 0;
        return nA !== nB ? nB - nA : b.id - a.id;
      }
      return 0;
    });

  return (
    <section id="menu-section" className="py-16 px-4 sm:px-6 max-w-7xl mx-auto">
      {/* Section Heading */}
      <div className="flex flex-col items-start gap-2 mb-8">
        <div className="relative inline-block">
          <h2 className="font-headline text-3xl sm:text-4xl text-[var(--text)] font-semibold tracking-tight">{t('Our Curated Menu')}</h2>
          <span className="absolute -bottom-1.5 left-0 w-20 h-1 rounded-full bg-secondary-container shadow-[0_0_12px_rgba(223,134,0,0.8)]" />
        </div>
        <p className="text-sm text-outline max-w-md">
          {t('Explore our wide selection of artisanal coffees, premium teas, mouth-watering burgers, wood-fired pizzas and more.')}
        </p>

        {/* Search Input & Sort Bar */}
        <div className="w-full flex flex-wrap items-center gap-3 mt-4">
          <div className="w-full max-w-md relative">
            <div className="relative flex items-center bg-surface-2/70 backdrop-blur-md rounded-xl p-1 shadow-inner border border-white/5">
              <span className="material-symbols-outlined text-outline ml-3 text-lg">search</span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('Search coffee, burgers, pizza...')}
                className="w-full bg-transparent px-3 py-2 text-[var(--text)] placeholder:text-outline text-sm focus:outline-none"
              />
              {searchQuery && (
                <button 
                  onClick={() => setSearchQuery('')}
                  className="p-1 mr-2 text-outline hover:text-[var(--text)]"
                >
                  <span className="material-symbols-outlined text-sm">close</span>
                </button>
              )}
            </div>
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            aria-label={t('Sort')}
            className="h-10 px-3 rounded-xl bg-surface-2/70 border border-white/10 text-xs font-semibold text-[var(--text)] focus:outline-none"
          >
            <option value="featured">{t('Featured')}</option>
            <option value="popular">{t('Most Popular')}</option>
            <option value="price_asc">{t('Price: Low to High')}</option>
            <option value="price_desc">{t('Price: High to Low')}</option>
            <option value="newest">{t('Newest')}</option>
          </select>
        </div>

        {/* Filter Chips Bar */}
        <div className="flex items-center gap-2 overflow-x-auto w-full pt-4 pb-2 no-scrollbar">
          {visibleCategories.map(cat => (
            <button
              key={cat.slug}
              onClick={() => setActiveCategory(cat.slug)}
              className={`flex-shrink-0 flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold transition-all duration-200 ${
                activeCategory === cat.slug
                  ? 'bg-secondary text-on-secondary shadow-[0_2px_10px_rgba(223,134,0,0.3)] font-bold'
                  : 'bg-surface-2 text-[var(--muted)] hover:text-[var(--text)] border border-white/5'
              }`}
            >
              <span className="material-symbols-outlined text-sm">{cat.icon}</span>
              <span>{t(cat.name)}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Item Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filteredItems.map(item => {
          const currentOpt = selectedOptions[item.id] || { temp: 'Hot', milk: 'Oat Silk (Barista)' };
          const notes = item.tasting_notes ? item.tasting_notes.split(',').filter(n => n.trim()) : [];
          
          // Determine if it's a beverage that requires temp/milk selections
          const isDrink = ['micro-lot-coffee', 'espresso-infusions', 'premium-tea'].includes(item.category_slug);

          return (
            <article 
              key={item.id}
              className="bg-surface-2 rounded-2xl p-5 shadow-xl border border-white/5 flex flex-col justify-between hover:border-secondary/30 transition-all duration-300"
            >
              <div>
                {/* Image Container */}
                <div className="relative w-full h-48 rounded-xl overflow-hidden mb-4 bg-surface-2">
                  <img
                    src={item.image_url || 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800'}
                    alt={item.name}
                    loading="lazy"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?w=800';
                    }}
                    className="w-full h-full object-cover transform hover:scale-105 transition-transform duration-500"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg-deep)]/80 via-transparent to-transparent" />
                  
                  {/* Rating Tag */}
                  {item.rating > 0 && (
                    <div className="absolute top-2.5 right-2.5 px-2.5 py-0.5 rounded-full bg-surface-2/80 backdrop-blur-md flex items-center gap-1 border border-white/10 shadow-md">
                      <span className="material-symbols-outlined text-secondary text-xs">star</span>
                      <span className="text-xs text-[var(--text)] font-semibold">{item.rating}</span>
                    </div>
                  )}

                  {/* Signature & Special Badges */}
                  <div className="absolute bottom-2.5 left-2.5 flex gap-1.5 items-center">
                    {item.is_signature && (
                      <div className="px-2.5 py-0.5 rounded-full bg-primary-container/80 backdrop-blur-md border border-primary/20">
                        <span className="text-[10px] text-primary tracking-wider uppercase font-bold">{t('Signature')}</span>
                      </div>
                    )}
                    {item.is_daily_special && (
                      <div className="px-2.5 py-0.5 rounded-full bg-amber-500 text-black">
                        <span className="text-[10px] tracking-wider uppercase font-bold">{t('Daily Special')}</span>
                      </div>
                    )}
                    {item.is_popular && (
                      <div className="px-2.5 py-0.5 rounded-full bg-rose-500 text-white">
                        <span className="text-[10px] tracking-wider uppercase font-bold">{t('Popular')}</span>
                      </div>
                    )}
                    {item.is_new && (
                      <div className="px-2.5 py-0.5 rounded-full bg-cyan-500 text-black">
                        <span className="text-[10px] tracking-wider uppercase font-bold">{t('New')}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Details */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-headline text-lg text-[var(--text)] font-semibold">{tItem(item.name)}</h3>
                    <p className="text-xs text-outline mt-1 leading-relaxed">{tItemDescription(item.description)}</p>
                  </div>
                  <span className="font-headline text-lg text-secondary font-bold whitespace-nowrap">{Number(item.price).toFixed(2)} {language === 'am' ? 'ብር' : 'ETB'}</span>
                </div>

                {/* Tasting Notes / Tags Chips */}
                {notes.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 my-3">
                    {notes.map((note, i) => (
                      <span key={i} className="px-2 py-0.5 rounded-full text-[11px] text-[#fff9f6] bg-primary-container/60 border border-secondary/20">
                        {note.trim()}
                      </span>
                    ))}
                  </div>
                )}

                {/* Custom Options (Hot/Iced & Milk) - Only for Drinks */}
                {isDrink && (
                  <div className="grid grid-cols-2 gap-2 mt-4 pt-2 border-t border-white/5">
                    {/* Temp Toggle */}
                    <div className="bg-surface-2 rounded-lg p-1 flex items-center justify-between text-xs">
                      <button
                        type="button"
                        onClick={() => handleTempChange(item.id, 'Hot')}
                        className={`w-1/2 py-1 rounded font-semibold transition-all ${
                          currentOpt.temp === 'Hot' ? 'bg-secondary text-on-secondary shadow-sm' : 'text-[var(--muted)]'
                        }`}
                      >
                        {t('Hot')}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTempChange(item.id, 'Iced')}
                        className={`w-1/2 py-1 rounded font-semibold transition-all ${
                          currentOpt.temp === 'Iced' ? 'bg-secondary text-on-secondary shadow-sm' : 'text-[var(--muted)]'
                        }`}
                      >
                        {t('Iced')}
                      </button>
                    </div>

                    {/* Milk Selector */}
                    <div className="relative bg-surface-2 rounded-lg flex items-center text-xs">
                      <select
                        value={currentOpt.milk}
                        onChange={(e) => handleMilkChange(item.id, e.target.value)}
                        className="w-full bg-transparent px-2 py-1 text-[var(--text)] appearance-none focus:outline-none cursor-pointer pr-6"
                      >
                        <option value="Oat Silk (Barista)" className="bg-surface-2 text-[var(--text)]">{t('Oat Silk (Barista)')}</option>
                        <option value="Whole Farmstead" className="bg-surface-2 text-[var(--text)]">{t('Whole Farmstead')}</option>
                        <option value="Sprouted Almond" className="bg-surface-2 text-[var(--text)]">{t('Sprouted Almond')}</option>
                        <option value="Macadamia Cream" className="bg-surface-2 text-[var(--text)]">{t('Macadamia Cream')}</option>
                      </select>
                      <span className="material-symbols-outlined text-outline absolute right-1.5 pointer-events-none text-sm">expand_more</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Card Footer Action */}
              <div className="mt-4 pt-3 flex items-center justify-between border-t border-white/5">
                <span className="text-[11px] text-outline">
                  {item.roast_level ? item.roast_level : item.category_slug.replace('-', ' ')}
                </span>
                <button
                  disabled={item.is_available_now === false}
                  onClick={() => onAddToCart(item, isDrink ? currentOpt.temp : '', isDrink ? currentOpt.milk : '')}
                  className="px-4 py-2 rounded-full bg-secondary hover:bg-tertiary-fixed text-on-secondary font-semibold text-xs transition-all shadow-md active:scale-95 flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <span className="material-symbols-outlined text-sm">add</span>
                  <span>{item.is_available_now === false ? t('Unavailable') : t('Add to Cart')}</span>
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
