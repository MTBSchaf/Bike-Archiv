import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bike as BikeIcon,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  Pencil,
  RefreshCw,
  ShoppingCart,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { Bike, OrderItem, Part, PartStatus } from '../types';

interface PartDetailViewProps {
  part: Part;
  bikes: Bike[];
  orderItems: OrderItem[];
  backLabel: string;
  onBack: () => void;
  onSelectBike: (bikeId: string) => void;
  onEditPart: (part: Part) => void;
  onDeletePart: (part: Part) => void;
  onOrderPart: (part: Part) => void;
  onMovePartStatus: (part: Part, status: 'in_stock' | 'defective') => Promise<void>;
  onAssignToBike: (part: Part, bikeId: string) => Promise<void>;
  onFetchImage: (part: Part, force?: boolean) => Promise<boolean>;
  onCopyText: (value: string, label?: string) => void;
}

const STATUS_LABELS: Record<PartStatus, string> = {
  in_use: 'In Verwendung',
  in_stock: 'Im Lager',
  defective: 'Defekt',
};

const STATUS_BADGE_CLASS: Record<PartStatus, string> = {
  in_use: 'badge badge-in-use',
  in_stock: 'badge badge-in-stock',
  defective: 'badge badge-defective',
};

const ORDER_STATUS_LABELS: Record<OrderItem['status'], string> = {
  open: 'Offen',
  ordered: 'Bestellt',
  received: 'Eingetroffen',
};

export function PartDetailView({
  part,
  bikes,
  orderItems,
  backLabel,
  onBack,
  onSelectBike,
  onEditPart,
  onDeletePart,
  onOrderPart,
  onMovePartStatus,
  onAssignToBike,
  onFetchImage,
  onCopyText,
}: PartDetailViewProps) {
  const [imageBusy, setImageBusy] = useState(false);
  const [assignBikeId, setAssignBikeId] = useState<string>(bikes[0]?.id || '');
  const [statusBusy, setStatusBusy] = useState(false);
  const autoTriedRef = useRef<Set<string>>(new Set());

  const installedBike = useMemo(
    () => (part.bikeId ? bikes.find((b) => b.id === part.bikeId) ?? null : null),
    [bikes, part.bikeId],
  );

  const linkedOrders = useMemo(
    () => orderItems.filter((item) => item.partId === part.id),
    [orderItems, part.id],
  );

  useEffect(() => {
    if (bikes.length > 0 && !bikes.some((b) => b.id === assignBikeId)) {
      setAssignBikeId(bikes[0].id);
    }
  }, [bikes, assignBikeId]);

  useEffect(() => {
    const needsRealPhoto =
      !part.imageUrl || part.imageUrl.startsWith('/images/parts/');
    if (!needsRealPhoto || autoTriedRef.current.has(part.id)) return;
    autoTriedRef.current.add(part.id);

    let active = true;
    setImageBusy(true);
    void onFetchImage(part, false).finally(() => {
      if (active) setImageBusy(false);
    });
    return () => {
      active = false;
    };
  }, [part, onFetchImage]);

  async function handleManualImageFetch() {
    setImageBusy(true);
    try {
      await onFetchImage(part, true);
    } finally {
      setImageBusy(false);
    }
  }

  async function handleAssign() {
    if (!assignBikeId) return;
    setStatusBusy(true);
    try {
      await onAssignToBike(part, assignBikeId);
    } finally {
      setStatusBusy(false);
    }
  }

  async function handleStatusChange(nextStatus: 'in_stock' | 'defective') {
    setStatusBusy(true);
    try {
      await onMovePartStatus(part, nextStatus);
    } finally {
      setStatusBusy(false);
    }
  }

  const isRealPhoto =
    Boolean(part.imageUrl) && !part.imageUrl.startsWith('/images/parts/');

  const specRows = useMemo(() => {
    const rows: Array<{ label: string; value: string }> = [
      { label: 'Bezeichnung', value: part.name },
    ];
    if (part.brand) rows.push({ label: 'Hersteller', value: part.brand });
    if (part.partNumber) rows.push({ label: 'Hersteller-Teilenummer', value: part.partNumber });
    rows.push({ label: 'Kategorie', value: part.category });
    if (part.subCategory) rows.push({ label: 'Unterkategorie', value: part.subCategory });
    rows.push({ label: 'Stückzahl', value: `${part.quantity}` });
    rows.push({ label: 'Status', value: STATUS_LABELS[part.status] });
    if (part.serialNumber) rows.push({ label: 'Seriennummer', value: part.serialNumber });
    if (installedBike) rows.push({ label: 'Verbaut in', value: installedBike.name });

    for (const s of part.structuredSpecs) {
      if (
        !rows.some(
          (r) =>
            r.label.toLowerCase() === s.label.toLowerCase() &&
            r.value.toLowerCase() === s.value.toLowerCase(),
        )
      ) {
        rows.push(s);
      }
    }
    return rows;
  }, [part, installedBike]);

  return (
    <section>
      <div className="part-detail-topbar">
        <button type="button" className="detail-back" style={{ marginBottom: 0 }} onClick={onBack}>
          <ArrowLeft size={15} />
          <span>{backLabel}</span>
        </button>

        <nav className="part-breadcrumb" aria-label="Brotkrumen">
          <span>{part.category}</span>
          {part.subCategory && (
            <>
              <ChevronRight size={14} />
              <span>{part.subCategory}</span>
            </>
          )}
          <ChevronRight size={14} />
          <span className="part-breadcrumb-current">{part.name}</span>
        </nav>
      </div>

      <div className="card part-detail-hero">
        <div className="part-detail-layout">
          <div className="part-detail-media-col">
            <div className={`part-detail-stage ${isRealPhoto ? 'has-photo' : ''}`}>
              {part.imageUrl ? (
                <img src={part.imageUrl} alt={part.name} />
              ) : (
                <div className="media-placeholder">
                  <Wrench size={46} />
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn btn-secondary btn-sm part-image-fetch-btn"
              onClick={() => void handleManualImageFetch()}
              disabled={imageBusy}
            >
              {imageBusy ? <RefreshCw size={14} className="spin" /> : <Globe size={14} />}
              <span>
                {imageBusy
                  ? 'Bild wird gesucht...'
                  : isRealPhoto
                    ? 'Bild aus Netz aktualisieren'
                    : 'Bild aus Netz laden'}
              </span>
            </button>
          </div>

          <div className="part-detail-summary">
            <div className="part-detail-eyebrow-row">
              {part.brand && <span className="bike-card-brand">{part.brand}</span>}
              <span className={STATUS_BADGE_CLASS[part.status]}>
                {STATUS_LABELS[part.status]}
              </span>
              {part.quantity > 1 && <span className="qty-pill">{part.quantity}×</span>}
            </div>

            <h1 className="part-detail-title">{part.name}</h1>

            {part.partNumber && (
              <div className="part-detail-sku-row">
                <span className="part-number-tag">Art.-Nr. {part.partNumber}</span>
                <button
                  type="button"
                  className="icon-btn"
                  title="Teilenummer kopieren"
                  aria-label="Teilenummer kopieren"
                  onClick={() => onCopyText(part.partNumber, 'Teilenummer kopiert')}
                >
                  <Copy size={14} />
                </button>
              </div>
            )}

            {part.specs && <p className="part-detail-lead">{part.specs}</p>}

            <div className="detail-meta-grid">
              <div className="detail-meta-item">
                <label>Kategorie</label>
                <span>{part.category}</span>
              </div>
              <div className="detail-meta-item">
                <label>Unterkategorie</label>
                <span>{part.subCategory || '–'}</span>
              </div>
              <div className="detail-meta-item">
                <label>Seriennummer</label>
                <span>
                  {part.serialNumber ? (
                    <span className="inline-copy-value">
                      <span className="mono">{part.serialNumber}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Seriennummer kopieren"
                        aria-label="Seriennummer kopieren"
                        onClick={() => onCopyText(part.serialNumber, 'Seriennummer kopiert')}
                      >
                        <Copy size={13} />
                      </button>
                    </span>
                  ) : (
                    '–'
                  )}
                </span>
              </div>
              <div className="detail-meta-item">
                <label>Verbaut in</label>
                <span>
                  {installedBike ? (
                    <button
                      type="button"
                      className="bike-link-pill"
                      onClick={() => onSelectBike(installedBike.id)}
                    >
                      <BikeIcon size={13} />
                      <span>{installedBike.name}</span>
                    </button>
                  ) : (
                    'Nicht verbaut'
                  )}
                </span>
              </div>
            </div>

            <div className="part-detail-actions">
              {part.manufacturerUrl && (
                <a
                  href={part.manufacturerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary btn-sm"
                >
                  <ExternalLink size={14} />
                  <span>Herstellerseite</span>
                </a>
              )}

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onOrderPart(part)}
              >
                <ShoppingCart size={14} />
                <span>Auf Bestellliste</span>
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onEditPart(part)}
              >
                <Pencil size={14} />
                <span>Bearbeiten</span>
              </button>

              {part.status !== 'in_stock' && (
                <button
                  type="button"
                  className="btn btn-subtle btn-sm"
                  disabled={statusBusy}
                  onClick={() => void handleStatusChange('in_stock')}
                >
                  <span>Ins Lager</span>
                </button>
              )}

              {part.status !== 'defective' && (
                <button
                  type="button"
                  className="btn btn-subtle btn-sm"
                  disabled={statusBusy}
                  onClick={() => void handleStatusChange('defective')}
                >
                  <span>Als defekt markieren</span>
                </button>
              )}

              <button
                type="button"
                className="btn btn-danger-outline btn-sm"
                onClick={() => onDeletePart(part)}
              >
                <Trash2 size={14} />
                <span>Löschen</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card section-card">
        <div className="section-header">
          <h2 className="section-title">Technische Daten</h2>
        </div>

        <div className="mfg-specs-table" role="table" aria-label="Technische Daten">
          {specRows.map((row, idx) => (
            <div key={`${row.label}-${idx}`} className="mfg-spec-row" role="row">
              <div className="mfg-spec-key" role="rowheader">
                {row.label}
              </div>
              <div className="mfg-spec-val" role="cell">
                {row.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {part.status === 'in_stock' && bikes.length > 0 && (
        <div className="card section-card">
          <div className="section-header">
            <h2 className="section-title">Bike-Zuordnung</h2>
          </div>
          <div className="inline-assign-row">
            <select
              className="select"
              value={assignBikeId}
              aria-label="Bike auswählen"
              onChange={(e) => setAssignBikeId(e.target.value)}
            >
              {bikes.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-primary"
              disabled={statusBusy || !assignBikeId}
              onClick={() => void handleAssign()}
            >
              <BikeIcon size={15} />
              <span>Am Bike verbauen</span>
            </button>
          </div>
        </div>
      )}

      {installedBike && (
        <div className="card section-card">
          <div className="section-header">
            <h2 className="section-title">Verbaut in Bike</h2>
          </div>
          <button
            type="button"
            className="linked-bike-banner"
            onClick={() => onSelectBike(installedBike.id)}
          >
            <div className="linked-bike-thumb">
              {installedBike.imageUrl ? (
                <img src={installedBike.imageUrl} alt={installedBike.name} />
              ) : (
                <BikeIcon size={22} />
              )}
            </div>
            <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
              <div className="item-title">{installedBike.name}</div>
              <div className="item-sub">
                {[
                  installedBike.brand,
                  installedBike.model,
                  installedBike.modelYear,
                  installedBike.frameSize,
                  installedBike.wheelSize,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            <ChevronRight size={16} />
          </button>
        </div>
      )}

      {part.notes && (
        <div className="card section-card">
          <div className="section-header">
            <h2 className="section-title">Notizen</h2>
          </div>
          <p className="part-detail-notes">{part.notes}</p>
        </div>
      )}

      {linkedOrders.length > 0 && (
        <div className="card section-card">
          <div className="section-header">
            <h2 className="section-title">Verknüpfte Bestellungen ({linkedOrders.length})</h2>
          </div>
          <div className="parts-group-list">
            {linkedOrders.map((order) => (
              <div key={order.id} className="part-row">
                <div>
                  <div className="item-title">
                    <span>{order.name}</span>
                    <span className="qty-pill">{order.quantity}×</span>
                  </div>
                  <div className="item-sub">
                    Status: {ORDER_STATUS_LABELS[order.status]}
                    {order.estimatedPrice !== null
                      ? ` · ${order.estimatedPrice.toFixed(2)} €`
                      : ''}
                  </div>
                </div>
                {order.shopUrl && (
                  <a
                    href={order.shopUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    <ExternalLink size={13} />
                    <span>Shop</span>
                  </a>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
