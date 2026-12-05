/** Small inline SVG icons. All inherit color from the parent via currentColor. */

function Svg({ size = 16, children, ...rest }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  )
}

export function CloseIcon(props) {
  return <Svg {...props}><path d="M6 6l12 12M18 6L6 18" /></Svg>
}

export function ChevronIcon({ direction = 'down', ...props }) {
  const paths = {
    down: 'M6 9l6 6 6-6',
    up: 'M6 15l6-6 6 6',
    left: 'M15 6l-6 6 6 6',
    right: 'M9 6l6 6-6 6',
  }
  return <Svg {...props}><path d={paths[direction]} /></Svg>
}

export function FilterIcon(props) {
  return <Svg {...props}><path d="M4 6h16M7 12h10M10 18h4" /></Svg>
}

export function ExternalLinkIcon(props) {
  return <Svg {...props}><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></Svg>
}

const WEATHER_SHAPES = {
  clear: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" />
    </>
  ),
  partly: (
    <>
      <circle cx="9" cy="9" r="3" />
      <path d="M9 3v1M3 9h1M4.8 4.8l.7.7M13.2 4.8l-.7.7" />
      <path d="M8 20h9a4 4 0 0 0 0-8 5 5 0 0 0-9.6 1.5A3.3 3.3 0 0 0 8 20z" />
    </>
  ),
  cloud: <path d="M7 19h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 12.5 3.3 3.3 0 0 0 7 19z" />,
  rain: (
    <>
      <path d="M7 15h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 8.5 3.3 3.3 0 0 0 7 15z" />
      <path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3" />
    </>
  ),
  storm: (
    <>
      <path d="M7 15h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 8.5 3.3 3.3 0 0 0 7 15z" />
      <path d="M12 15l-2 3h3l-2 3" />
    </>
  ),
  snow: (
    <>
      <path d="M7 15h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 8.5 3.3 3.3 0 0 0 7 15z" />
      <path d="M8 18v.01M12 19v.01M16 18v.01M10 21v.01M14 21v.01" />
    </>
  ),
  fog: <path d="M4 8h16M4 12h16M7 16h13M4 16h.01" />,
  wind: <path d="M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7" />,
}

/** Map NOAA short_forecast text to a weather icon name. */
function weatherKind(forecast) {
  if (!forecast) return 'partly'
  const f = forecast.toLowerCase()
  if (f.includes('thunder') || f.includes('storm')) return 'storm'
  if (f.includes('snow') || f.includes('wintry') || f.includes('blizzard')) return 'snow'
  if (f.includes('fog') || f.includes('hazy') || f.includes('smoke')) return 'fog'
  if (f.includes('rain') || f.includes('shower') || f.includes('drizzle')) return 'rain'
  if (f.includes('overcast') || f.includes('cloudy')) return 'cloud'
  if (f.includes('mostly sunny') || f.includes('partly')) return 'partly'
  if (f.includes('sunny') || f.includes('clear')) return 'clear'
  if (f.includes('wind') || f.includes('breezy')) return 'wind'
  return 'partly'
}

export function WeatherIcon({ forecast, size = 24 }) {
  return <Svg size={size}>{WEATHER_SHAPES[weatherKind(forecast)]}</Svg>
}
