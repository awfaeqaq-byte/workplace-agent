// Stable local artwork, including for the compact rail. No avatar requests
// are made and the colors convey identity, never presence or authorization.
const themes=[
  ['#d5e9df','#17695b','#fbab53'],['#e3e4fc','#55458c','#f9b98f'],
  ['#f8e3ce','#974625','#eb8155'],['#d9ebf6','#27597f','#70b7cb'],
  ['#f6dfeb','#884567','#e89ca9'],['#e9edd0','#516837','#edb552']
]
export function PeerAvatar({name,size=34}:{name:string;size?:number}){
  let hash=7
  for(const ch of name)hash=(Math.imul(hash,31)+ch.charCodeAt(0))>>>0
  const [paper,ink,accent]=themes[((hash^(hash>>>6))>>>0)%themes.length]
  const style=(hash>>>14)%4
  return <svg aria-hidden="true" className="pr-avatar" viewBox="0 0 40 40" width={size} height={size}>
    <circle cx="20" cy="20" r="20" fill={paper}/>
    <g fill={ink}>
      {style===0?<path d="M20 16C8 15 11 5 12 5c6 1 9 4 8 11M20 16C20 9 26 7 29 8c-1 5-4 9-9 8"/>:
        style===1?<path d="M9 19 9 9q0-2 2-1l8 6h2l8-6q2-1 2 1v10Z"/>:
          style===2?<path d="M12 18C9 16 6 9 9 8s8 3 10 7l3 1c1-4 7-11 10-8 2 3-2 9-5 11Z"/>:
            <><path d="M19 15V9h2v6Z"/><circle cx="20" cy="8" r="3" fill={accent}/></>}
      <rect x="7" y="13" width="26" height="19" rx={style===3?7:10}/>
    </g>
    <g fill="white">
      <rect x="14" y="19" width="3.1" height="5.6" rx="1.55"/>
      <rect x="22.9" y="19" width="3.1" height="5.6" rx="1.55"/>
    </g>
    <path d="M18 26.8q2 1.8 4 0" fill="none" stroke={accent} strokeWidth="1.6" strokeLinecap="round"/>
  </svg>
}
