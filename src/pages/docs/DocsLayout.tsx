import { useState, useEffect } from 'react'
import { Outlet, NavLink, Link, useLocation } from 'react-router-dom'
import { Menu, X, ExternalLink, Sun, Moon } from 'lucide-react'
import { useTheme } from '../../lib/ThemeContext'
import { HashPayLinkCheckoutBrand } from '../../components/CheckoutChrome'

export const DOCS_NAV = [
 {group:'Developer API',items:[{label:'Build with Hash PayLink',path:'/docs',end:true},{label:'Accept your first payment',path:'/docs/getting-started'},{label:'Checkout API',path:'/docs/api'},{label:'Marketplace Payments',path:'/docs/marketplaces'},{label:'Polymarket funding',path:'/docs/funding'}]},
 {group:'Pocket by Hash PayLink',items:[{label:'Your wallet and payments',path:'/docs/pocket',end:true},{label:'Pay a business',path:'/docs/pocket/pay'},{label:'Send, receive and request',path:'/docs/pocket/transfers'},{label:'Swap and bridge',path:'/docs/pocket/exchange'},{"label":"Stocks","path":"/docs/pocket/stocks"},{"label":"Earn yield","path":"/docs/pocket/earn"},{"label":"Travel eSIM","path":"/docs/pocket/esim"},{"label":"Bills and bank transfers","path":"/docs/pocket/local-payments"},{"label":"Gifts","path":"/docs/pocket/gifts"},{"label":"XPay and terminals","path":"/docs/pocket/collect"},{"label":"Activity, account and support","path":"/docs/pocket/account"}]},
 {group:'Reference, policies & compliance',items:[{label:'Keys and environments',path:'/docs/environment'},{label:'Payment security',path:'/docs/security'},{label:'Business review and limits',path:'/docs/compliance'},{label:'Terms and conditions',path:'/docs/terms'},{label:'Business agreement',path:'/docs/business-agreement'},{label:'Privacy policy',path:'/docs/privacy'},{label:'Delete your Pocket account',path:'/docs/account-deletion'}]}
];

export default function DocsLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const { theme, toggle } = useTheme()
  const { pathname, hash } = useLocation()
  useEffect(() => { if (!hash) window.scrollTo(0, 0) }, [pathname, hash])

  return (
    <div className="min-h-screen bg-white dark:bg-gray-950 font-inter">
      {/* Top bar */}
      <header className="sticky top-0 z-50 h-16 border-b border-gray-200 dark:border-gray-800 bg-white/95 dark:bg-gray-950/95 backdrop-blur-sm">
        <div className="flex items-center justify-between h-full px-3 sm:px-6 max-w-screen-xl mx-auto">
          <div className="flex min-w-0 items-center gap-2 sm:gap-4">
            <button
              onClick={() => setSidebarOpen(o => !o)}
              aria-label={sidebarOpen?'Close documentation navigation':'Open documentation navigation'}
              className="lg:hidden flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800 transition-colors"
            >
              {sidebarOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <Link to="/docs" aria-label="Hash PayLink documentation home" className="flex min-h-11 shrink-0 items-center">
              <HashPayLinkCheckoutBrand className="mb-0 sm:mb-0" />
            </Link>
            <span className="hidden sm:inline-flex border-l border-gray-200 pl-4 text-sm text-gray-500 dark:border-gray-800 dark:text-gray-400">Docs</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={toggle}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
              aria-label="Toggle dark mode"
            >
              {theme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>
            <a
              href="https://developer.hashpaylink.com"
              className="hidden sm:flex items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Developer dashboard
            </a>
          </div>
        </div>
      </header>

      <div className="flex max-w-screen-xl mx-auto">
        {/* Sidebar */}
        <aside
          className={`
            fixed lg:sticky top-16 z-40 h-[calc(100vh-4rem)]
            w-72 shrink-0 overflow-y-auto
            border-r border-gray-200 dark:border-gray-800
            bg-white dark:bg-gray-950
            transition-transform duration-200
            lg:translate-x-0
            ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
          `}
        >
          <nav className="py-6 px-3 space-y-5">
            {DOCS_NAV.map((section) => (
              <div key={section.group}>
                <p className="px-3 mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-gray-400 dark:text-gray-600">
                  {section.group}
                </p>
                <ul className="space-y-0.5">
                  {section.items.map((item) => (
                    <li key={item.path}>
                      <NavLink
                        to={item.path}
                        end={'end' in item ? item.end : false}
                        onClick={() => setSidebarOpen(false)}
                        className={({ isActive }) =>
                          `flex items-center px-3 py-2 rounded-lg text-sm transition-colors ${
                            isActive
                              ? 'bg-gray-100 dark:bg-gray-900 text-gray-950 dark:text-white font-medium'
                              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-900'
                          }`
                        }
                      >
                        {item.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        {/* Mobile overlay */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-30 bg-black/20 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Content */}
        <main className="flex-1 min-w-0 px-6 lg:px-16 py-12 max-w-3xl">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
