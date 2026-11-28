import { useMemo, useState, type FormEvent } from 'react';
import {
  Bike as BikeIcon,
  Check,
  ChevronRight,
  ExternalLink,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Wrench,
} from 'lucide-react';
import { api } from '../api';
import {
  PART_CATEGORIES,
  type Bike,
  type OrderItem,
  type Part,
  type WebPartResult,
} from '../types';

type SearchScope = 'all' | 'archive' | 'web';

interface SearchViewProps {
  bikes: Bike[];
  parts: Part[];
  orderItems: OrderItem[];
  onSelectBike: (bikeId: string) => void;
  onSelectPart: (part: Part) => void;
  onEditOrder: (item: OrderItem) => void;
  onQuickAddWebPart: (item: WebPartResult) => Promise<Part>;
  onCustomizeAddWebPart: (item: WebPartResult) => Promise<void>;
  onOrderWebPart: (item: WebPartResult) => void;
}

function formatPrice(price: number | null, currency: string): string {
  if (price === null) return '';
  const symbol = currency === 'USD' ? '$' : '€';
  return `${price.toFixed(2)} ${symbol}`;
}

export function SearchView({
  bikes,
  parts,
  orderItems,
  onSelectBike,
  onSelectPart,
  onEditOrder,
  onQuickAddWebPart,
  onCustomizeAddWebPart,
  onOrderWebPart,
}: SearchViewProps) {
  const [scope, setScope] = useState<SearchScope>('all');
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const [webLoading, setWebLoading] = useState(false);
  const [webError, setWebError] = useState('');
  const [webOffline, setWebOffline] = useState(false);
  const [webExecutedQuery, setWebExecutedQuery] = useState('');
  const [webResults, setWebResults] = useState<WebPartResult[]>([]);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [addedByWebId, setAddedByWebId] = useState<Record<string, Part>>({});

  const showArchive = scope === 'all' || scope === 'archive';
  const showWeb = scope === 'all' || scope === 'web';

  const archiveMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hasFilter = Boolean(q) || categoryFilter !== 'all';
    if (!hasFilter) {
      return { bikes: [], parts: [], orderItems: [] };
    }

    const matchedBikes =
      categoryFilter !== 'all' && !q
        ? []
        : bikes.filter((b) =>
            [
              b.name,
              b.brand,
              b.model,
              b.category,
              b.frameSize,
              b.wheelSize,
              b.color,
              b.serialNumber,
              b.notes,
              ...(b.serials || []).flatMap((s) => [s.label, s.serialNumber, s.notes]),
            ].some((val) => String(val || '').toLowerCase().includes(q)),
          );

    const matchedParts = parts.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return [
        p.name,
        p.brand,
        p.category,
        p.subCategory,
        p.partNumber,
        p.specs,
        p.serialNumber,
        p.bikeName,
        p.notes,
        ...(p.structuredSpecs || []).flatMap((s) => [s.label, s.value]),
      ].some((val) => String(val || '').toLowerCase().includes(q));
    });

    const matchedOrders = orderItems.filter((o) => {
      if (categoryFilter !== 'all' && o.category !== categoryFilter) return false;
      if (!q) return true;
      return [o.name, o.brand, o.category, o.bikeName, o.notes, o.shopUrl].some((val) =>
        String(val || '').toLowerCase().includes(q),
      );
    });

    return {
      bikes: matchedBikes,
      parts: matchedParts,
      orderItems: matchedOrders,
    };
  }, [bikes, parts, orderItems, query, categoryFilter]);

  const archiveTotalCount =
    archiveMatches.bikes.length +
    archiveMatches.parts.length +
    archiveMatches.orderItems.length;

  async function runWebSearch(targetQuery = query, targetCategory = categoryFilter) {
    const trimmed = targetQuery.trim();
    if (trimmed.length < 2) {
      setWebError('Bitte mindestens 2 Zeichen oder eine Produkt-URL eingeben.');
      return;
    }

    setWebLoading(true);
    setWebError('');
    setWebOffline(false);
    try {
      const res = await api.searchWebParts(
        trimmed,
        targetCategory !== 'all' ? targetCategory : undefined,
      );
      setWebResults(res.results);
      setWebOffline(res.offline);
      setWebExecutedQuery(res.query);
    } catch (err) {
      setWebError(err instanceof Error ? err.message : 'Web-Suche fehlgeschlagen.');
    } finally {
      setWebLoading(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (showWeb) {
      void runWebSearch();
    }
  }

  async function handleQuickAdd(item: WebPartResult) {
    setBusyItemId(item.id);
    try {
      const created = await onQuickAddWebPart(item);
      setAddedByWebId((prev) => ({ ...prev, [item.id]: created }));
    } finally {
      setBusyItemId(null);
    }
  }

  async function handleCustomizeAdd(item: WebPartResult) {
    setBusyItemId(item.id);
    try {
      await onCustomizeAddWebPart(item);
    } finally {
      setBusyItemId(null);
    }
  }

  const hasArchiveInput = Boolean(query.trim()) || categoryFilter !== 'all';

  return (
    <section>
      <div className="page-header">
        <h1 className="page-title">Suche</h1>
      </div>

      <form className="card search-panel-card" onSubmit={handleSubmit}>
        <div className="segmented cols-3" role="tablist" aria-label="Suchbereich">
          {(
            [
              ['all', 'Archiv & Netz'],
              ['archive', 'Archiv'],
              ['web', 'Netz'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={scope === key}
              className={`segmented-btn ${scope === key ? 'active' : ''}`}
              onClick={() => setScope(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="search-bar-row">
          <div className="search-field search-field-grow">
            <Search size={16} />
            <input
              type="search"
              className="search-input search-input-full"
              placeholder={
                scope === 'archive'
                  ? 'Im Archiv nach Teilen, Bikes oder Bestellungen suchen...'
                  : 'Teil, Hersteller, Teilenummer oder Produkt-URL...'
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <select
            className="select-input"
            aria-label="Kategorie filtern"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="all">Alle Kategorien</option>
            {PART_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          {showWeb && (
            <button type="submit" className="btn btn-primary" disabled={webLoading}>
              {webLoading ? <RefreshCw size={15} className="spin" /> : <Globe size={15} />}
              <span>{webLoading ? 'Sucht...' : 'Im Netz suchen'}</span>
            </button>
          )}
        </div>
      </form>

      {showArchive && (
        <div className="search-section">
          <div className="section-header" style={{ marginBottom: 12 }}>
            <h2 className="section-title">
              Archiv{hasArchiveInput ? ` (${archiveTotalCount})` : ''}
            </h2>
          </div>

          {!hasArchiveInput ? (
            <div className="card empty-state" style={{ padding: '28px 20px' }}>
              <Search size={24} />
              <p>Suchbegriff eingeben oder Kategorie wählen, um das Archiv zu durchsuchen.</p>
            </div>
          ) : archiveTotalCount === 0 ? (
            <div className="card empty-state" style={{ padding: '28px 20px' }}>
              <Wrench size={24} />
              <p>Keine Treffer im lokalen Archiv.</p>
            </div>
          ) : (
            <div className="search-archive-groups">
              {archiveMatches.parts.length > 0 && (
                <div className="card section-card" style={{ marginBottom: 0 }}>
                  <h3 className="parts-group-title">
                    Teile ({archiveMatches.parts.length})
                  </h3>
                  <div className="parts-group-list">
                    {archiveMatches.parts.map((part) => (
                      <button
                        key={part.id}
                        type="button"
                        className="part-row part-row-clickable search-result-row"
                        onClick={() => onSelectPart(part)}
                      >
                        <div className="part-row-main">
                          <div
                            className={`part-thumb ${
                              part.imageUrl && !part.imageUrl.startsWith('/images/parts/')
                                ? 'has-photo'
                                : ''
                            }`}
                          >
                            {part.imageUrl ? (
                              <img src={part.imageUrl} alt={part.name} loading="lazy" />
                            ) : (
                              <Wrench size={16} />
                            )}
                          </div>
                          <div style={{ minWidth: 0, textAlign: 'left' }}>
                            <div className="item-title">
                              <span>{part.name}</span>
                              {part.brand && (
                                <span
                                  style={{
                                    fontWeight: 450,
                                    color: 'var(--text-secondary)',
                                    fontSize: 12.5,
                                  }}
                                >
                                  {part.brand}
                                </span>
                              )}
                              {part.partNumber && (
                                <span className="part-number-tag">{part.partNumber}</span>
                              )}
                            </div>
                            <div className="item-sub">
                              {part.category}
                              {part.bikeName ? ` · ${part.bikeName}` : ' · Lager/Bestand'}
                            </div>
                          </div>
                        </div>
                        <ChevronRight size={16} />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {archiveMatches.bikes.length > 0 && (
                <div className="card section-card" style={{ marginBottom: 0 }}>
                  <h3 className="parts-group-title">
                    Bikes ({archiveMatches.bikes.length})
                  </h3>
                  <div className="parts-group-list">
                    {archiveMatches.bikes.map((bike) => (
                      <button
                        key={bike.id}
                        type="button"
                        className="part-row part-row-clickable search-result-row"
                        onClick={() => onSelectBike(bike.id)}
                      >
                        <div className="part-row-main">
                          <div className="part-thumb">
                            {bike.imageUrl ? (
                              <img src={bike.imageUrl} alt={bike.name} loading="lazy" />
                            ) : (
                              <BikeIcon size={16} />
                            )}
                          </div>
                          <div style={{ minWidth: 0, textAlign: 'left' }}>
                            <div className="item-title">{bike.name}</div>
                            <div className="item-sub">
                              {[bike.brand, bike.model, bike.modelYear, bike.frameSize]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          </div>
                        </div>
                        <ChevronRight size={16} />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {archiveMatches.orderItems.length > 0 && (
                <div className="card section-card" style={{ marginBottom: 0 }}>
                  <h3 className="parts-group-title">
                    Bestellliste ({archiveMatches.orderItems.length})
                  </h3>
                  <div className="parts-group-list">
                    {archiveMatches.orderItems.map((order) => (
                      <button
                        key={order.id}
                        type="button"
                        className="part-row part-row-clickable search-result-row"
                        onClick={() => onEditOrder(order)}
                      >
                        <div className="part-row-main">
                          <div className="part-thumb">
                            {order.imageUrl ? (
                              <img src={order.imageUrl} alt={order.name} loading="lazy" />
                            ) : (
                              <ShoppingCart size={16} />
                            )}
                          </div>
                          <div style={{ minWidth: 0, textAlign: 'left' }}>
                            <div className="item-title">
                              <span>{order.name}</span>
                              <span className="qty-pill">{order.quantity}×</span>
                            </div>
                            <div className="item-sub">
                              {order.brand ? `${order.brand} · ` : ''}
                              {order.category}
                            </div>
                          </div>
                        </div>
                        <ChevronRight size={16} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showWeb && (
        <div className="search-section">
          <div className="section-header" style={{ marginBottom: 12 }}>
            <h2 className="section-title">
              Internet-Ergebnisse{webExecutedQuery ? ` (${webResults.length})` : ''}
            </h2>
          </div>

          {webError && <div className="form-error" style={{ marginBottom: 14 }}>{webError}</div>}

          {webLoading ? (
            <div className="card empty-state" style={{ padding: '36px 20px' }}>
              <RefreshCw size={24} className="spin" />
              <p>Teile-Kataloge im Internet werden durchsucht...</p>
            </div>
          ) : webOffline ? (
            <div className="card empty-state" style={{ padding: '32px 20px' }}>
              <Globe size={24} />
              <p>Keine Internetverbindung zu den Produktkatalogen möglich.</p>
            </div>
          ) : !webExecutedQuery ? (
            <div className="card empty-state" style={{ padding: '32px 20px' }}>
              <Globe size={24} />
              <p>Suchbegriff oder direkte Hersteller-/Shop-URL eingeben und „Im Netz suchen“ wählen.</p>
            </div>
          ) : webResults.length === 0 ? (
            <div className="card empty-state" style={{ padding: '32px 20px' }}>
              <Wrench size={24} />
              <p>Keine passenden Teile im Netz für „{webExecutedQuery}“ gefunden.</p>
            </div>
          ) : (
            <div className="web-results-grid">
              {webResults.map((item) => {
                const isBusy = busyItemId === item.id;
                const addedPart = addedByWebId[item.id];
                const priceLabel = formatPrice(item.price, item.currency);

                return (
                  <article key={item.id} className="card web-result-card">
                    <div className="web-result-media">
                      {item.imageUrl ? (
                        <img src={item.imageUrl} alt={item.name} loading="lazy" />
                      ) : (
                        <div className="media-placeholder">
                          <Wrench size={28} />
                        </div>
                      )}
                    </div>

                    <div className="web-result-body">
                      <div className="web-result-top">
                        <span className="bike-card-brand">{item.brand || item.source}</span>
                        <span className="meta-chip">{item.category}</span>
                      </div>

                      <h3 className="web-result-title">{item.name}</h3>

                      <div className="web-result-meta">
                        <span>{item.source}</span>
                        {priceLabel && <strong>{priceLabel}</strong>}
                      </div>

                      {item.specs && <p className="web-result-specs">{item.specs}</p>}

                      <div className="web-result-actions">
                        {addedPart ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => onSelectPart(addedPart)}
                          >
                            <Check size={14} />
                            <span>Im Archiv öffnen</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={isBusy}
                            onClick={() => void handleQuickAdd(item)}
                          >
                            <Plus size={14} />
                            <span>{isBusy ? 'Lädt...' : 'Ins Lager'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={isBusy}
                          onClick={() => void handleCustomizeAdd(item)}
                        >
                          <Pencil size={13} />
                          <span>Anpassen</span>
                        </button>

                        <button
                          type="button"
                          className="icon-btn"
                          title="Auf Bestellliste setzen"
                          aria-label="Auf Bestellliste setzen"
                          onClick={() => onOrderWebPart(item)}
                        >
                          <ShoppingCart size={15} />
                        </button>

                        {item.manufacturerUrl && (
                          <a
                            href={item.manufacturerUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="icon-btn"
                            title="Produktseite öffnen"
                            aria-label="Produktseite öffnen"
                          >
                            <ExternalLink size={15} />
                          </a>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
