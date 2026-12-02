import React, { useLayoutEffect, useRef, useState } from 'react'
import { Pencil, PencilOff } from 'lucide-react'
import { TextField } from '../FormField/FormField'
import './EditableField.css'

export interface EditableFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  value: string
  onChange?: (value: string, e: React.ChangeEvent<HTMLInputElement>) => void
  disabled?: boolean
  selected?: boolean
  iconTitle?: string
  showIcon?: boolean
  /** A short label inside the frame, on the right before the pencil (a device's type beside its name). */
  tag?: string
  /** The value is refused (an error frame; `title` says why). */
  error?: boolean
  className?: string
  inputClassName?: string
}

export const EditableField: React.FC<EditableFieldProps> = ({
  value,
  onChange,
  disabled = false,
  selected = false,
  iconTitle,
  showIcon = true,
  tag,
  error = false,
  className = '',
  inputClassName = '',
  title,
  placeholder,
  type = 'text',
  maxLength,
  onBlur,
  onClick,
  ...rest
}) => {
  const isBlocked = disabled || rest.readOnly
  const statusClass = isBlocked ? 'is-blocked' : selected ? 'is-selected' : 'is-editable'
  const computedIconTitle = iconTitle || (isBlocked ? 'Locked (Read-only)' : 'Editable field')
  // The text stops before the tag: the input's right padding is the tag's width and the pencil's.
  const tagRef = useRef<HTMLSpanElement>(null)
  const [tagWidth, setTagWidth] = useState(0)
  useLayoutEffect(() => setTagWidth(tagRef.current?.offsetWidth ?? 0), [tag])

  return (
    <div className={`adorned-field-wrap editable-field-wrap ${statusClass}${error ? ' is-error' : ''} ${className}`.trim()}>
      <TextField
        type={type}
        className={`editable-field-input ${inputClassName}`.trim()}
        value={value}
        disabled={disabled}
        title={title}
        placeholder={placeholder}
        maxLength={maxLength}
        onClick={onClick}
        onBlur={onBlur}
        onChange={(e) => onChange?.(e.target.value, e)}
        {...rest}
        {...(tag ? { style: { ...rest.style, paddingRight: tagWidth + 36 } } : {})}
      />
      {tag && <span ref={tagRef} className="editable-field-tag" title={tag}>{tag}</span>}
      {showIcon && (
        <span className="field-adornment-slot" title={computedIconTitle}>
          {isBlocked ? (
            <PencilOff className="field-adornment-icon is-blocked" aria-hidden="true" />
          ) : (
            <Pencil className="field-adornment-icon is-editable" aria-hidden="true" />
          )}
        </span>
      )}
    </div>
  )
}
