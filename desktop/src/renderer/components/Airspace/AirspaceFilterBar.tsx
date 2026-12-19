import React from 'react';
import { Search, X } from 'lucide-react';
import CustomSelect from '../ui/CustomSelect';
import ToggleSwitch from '../Settings/ToggleSwitch';
import {
  AIRSPACE_LANGUAGES,
  AIRSPACE_SORT_OPTIONS,
  AIRSPACE_TAGS,
  type AirspaceSort,
} from '../../services/directory/directoryValidation';
import { useCanAccessNsfw } from '../../hooks/ui/useCanAccessNsfw';

interface AirspaceFilterBarProps {
  q: string;
  tags: string[];
  language: string;
  serverTag: string;
  sort: AirspaceSort;
  includeNsfw: boolean;
  onQueryChange: (q: string) => void;
  onToggleTag: (slug: string) => void;
  onLanguageChange: (language: string) => void;
  onServerTagChange: (serverTag: string) => void;
  onSortChange: (sort: AirspaceSort) => void;
  onIncludeNsfwChange: (include: boolean) => void;
  onClearFilters: () => void;
}

const LANGUAGE_OPTIONS = [
  { value: '', label: 'All languages' },
  ...AIRSPACE_LANGUAGES.map((lang) => ({ value: lang.code, label: lang.label })),
];

const SORT_OPTIONS = AIRSPACE_SORT_OPTIONS.map((opt) => ({
  value: opt.value,
  label: opt.label,
}));

const AirspaceFilterBar: React.FC<AirspaceFilterBarProps> = ({
  q,
  tags,
  language,
  serverTag,
  sort,
  includeNsfw,
  onQueryChange,
  onToggleTag,
  onLanguageChange,
  onServerTagChange,
  onSortChange,
  onIncludeNsfwChange,
  onClearFilters,
}) => {
  const { canAccess: canAccessNsfw } = useCanAccessNsfw();
  const hasActiveFilters =
    Boolean(q.trim()) ||
    tags.length > 0 ||
    Boolean(language) ||
    Boolean(serverTag.trim()) ||
    (canAccessNsfw && includeNsfw);

  return (
    <section className="airspace-filters" aria-label="Airspace search and filters">
      <div className="airspace-filters__row">
        <div className="airspace-filters__search-wrap">
          <Search size={16} className="airspace-filters__search-icon" aria-hidden="true" />
          <input
            type="search"
            className="airspace-filters__search-input"
            aria-label="Search Airspace servers"
            placeholder="Search servers by name, description, or keyword…"
            value={q}
            onChange={(e) => onQueryChange(e.target.value)}
          />
          {q && (
            <button
              type="button"
              className="airspace-filters__search-clear"
              aria-label="Clear search query"
              onClick={() => onQueryChange('')}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        <input
          type="text"
          className="airspace-filters__server-tag-input"
          aria-label="Filter by server tag"
          placeholder="Server tag prefix…"
          maxLength={16}
          value={serverTag}
          onChange={(e) => onServerTagChange(e.target.value)}
        />

        <CustomSelect
          id="airspace-language-filter"
          ariaLabel="Filter by primary language"
          className="airspace-filters__select"
          options={LANGUAGE_OPTIONS}
          value={language}
          onChange={onLanguageChange}
        />

        <CustomSelect
          id="airspace-sort-select"
          ariaLabel="Sort Airspace servers"
          className="airspace-filters__select"
          options={SORT_OPTIONS}
          value={sort}
          onChange={(val) => onSortChange(val as AirspaceSort)}
        />
      </div>

      <div className="airspace-filters__tags-row" role="group" aria-label="Topic tags">
        {AIRSPACE_TAGS.map((tag) => {
          const active = tags.includes(tag.slug);
          return (
            <button
              key={tag.slug}
              type="button"
              className={`airspace-tag-chip${active ? ' active' : ''}`}
              aria-pressed={active}
              onClick={() => onToggleTag(tag.slug)}
            >
              {tag.label}
            </button>
          );
        })}
      </div>

      <div className="airspace-filters__meta-row">
        {canAccessNsfw && (
          <div className="airspace-filters__nsfw-toggle">
            <ToggleSwitch
              id="airspace-include-nsfw"
              checked={includeNsfw}
              onChange={onIncludeNsfwChange}
              ariaLabelledBy="airspace-include-nsfw-label"
            />
            <span id="airspace-include-nsfw-label" className="airspace-filters__nsfw-label">
              Show NSFW servers
            </span>
          </div>
        )}

        {hasActiveFilters && (
          <button type="button" className="airspace-filters__clear-btn" onClick={onClearFilters}>
            Clear filters
          </button>
        )}
      </div>
    </section>
  );
};

export default AirspaceFilterBar;
