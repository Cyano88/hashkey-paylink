export default function HashPayLinkBrand({compact=false,signIn=false}:{compact?:boolean;signIn?:boolean}){
 return <span className="inline-flex shrink-0 items-center gap-[.36em] whitespace-nowrap font-bold leading-none tracking-[-.03em]">
  {/* The visible mark occupies 454 of the original canvas's 1000 pixels. */}
  <span className="block h-[.96em] w-[.96em] shrink-0 overflow-hidden">
   <img src="/hash-logo-transparent.png" alt="" className={'block h-full w-full scale-[2.2] dark:invert'+(signIn?' lg:invert':'')}/>
  </span>
  <span className={compact?'sr-only sm:not-sr-only':undefined}>Hash PayLink</span>
 </span>
}
