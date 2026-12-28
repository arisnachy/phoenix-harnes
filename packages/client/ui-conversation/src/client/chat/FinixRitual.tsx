import css from './FinixRitual.module.css'

/** Time-local props on the same stage as the wings. No clocks or random choices during render. */
export function FinixRitual({ scene, id }: { readonly scene: string; readonly id: string }) {
  const url = (key: string) => 'url(#' + id + '-' + key + ')'
  return <g data-finix-ritual={scene} className={css.scene} strokeLinecap="round" strokeLinejoin="round">
    <defs>
      <linearGradient id={id+'-wood'} x2=".3" y2="1">
        <stop stopColor="#ffe59a"/><stop offset=".48" stopColor="#f4a343"/><stop offset="1" stopColor="#a63d28"/>
      </linearGradient>
      <linearGradient id={id+'-page'} x2="0" y2="1">
        <stop stopColor="#fffefa"/><stop offset="1" stopColor="#ffdfab"/>
      </linearGradient>
      <radialGradient id={id+'-velvet'} cx=".35" cy=".24" r=".85">
        <stop stopColor="#aba5ff"/><stop offset=".64" stopColor="#6760c7"/><stop offset="1" stopColor="#352972"/>
      </radialGradient>
    </defs>
    {scene==='hologram' && <>
      <ellipse cx="60" cy="96" rx="27" ry="6" fill="#164278" stroke="#52d8fc" strokeWidth="2"/>
      <path d="M38 95 29 60H91L82 95Z" fill="#52d8fc" opacity=".25"/>
      <g className={css.holo} stroke="#b5ffff" strokeWidth="1.5">
        <path d="M60 52 79 63 60 74 41 63Z" fill="#64dafa"/>
        <path d="M41 63 60 74V96L41 85Z" fill="#3587cc"/>
        <path d="M79 63 60 74V96L79 85Z" fill="#284b98"/>
      </g>
    </>}
    {scene==='sketch' && <>
      <g transform="rotate(-6 57 82)">
        <rect x="30" y="63" width="51" height="38" rx="5" fill="#287774"/>
        <rect x="32" y="62" width="47" height="36" rx="4" fill={url('page')} stroke="#ab7651"/>
        {[39,47,55,63,71].map(x=><path key={x} d={'M'+x+' 60v5'} stroke="#594765" strokeWidth="2.8"/>)}
        <circle cx="45" cy="75" r="5" fill="#ffaf45"/>
        <path d="M35 93 48 80 55 87 64 74 76 93Z" fill="#52bcb2"/>
        <path d="M35 93 48 80 55 87 64 74 76 93" stroke="#217774" strokeWidth="2" fill="none" className={css.line}/>
      </g>
      <g className={css.pencil} transform="translate(0 0)">
        <path d="m56 88 5-10 24-20 6 7-25 20Z" fill="#ffd167" stroke="#844126"/>
        <path d="m61 78 5 7-10 3Z" fill="#ffeed8"/><path d="m56 88 3-5 2 3Z" fill="#392c49"/>
        <path d="m85 58 4-3q5-2 6 6l-4 4Z" fill="#fb7781" stroke="#9b423a"/>
        <ellipse cx="82" cy="75" rx="9" ry="6" fill={url('wood')} transform="rotate(-30 82 75)"/>
      </g>
    </>}
    {scene==='ukulele' && <>
      <g className={css.strum}>
        <path d="M57 71C43 55 20 72 30 91C37 105 53 100 59 92C75 97 82 68 65 68Z" fill={url('wood')} stroke="#863621" strokeWidth="2"/>
        <circle cx="57" cy="81" r="8" fill="#51263b" stroke="#fff2ae" strokeWidth="2"/>
        <path d="M67 71 99 53 104 62 70 82Z" fill="#653b38"/>
        <path d="m96 53 12-7 6 10-12 7Z" fill={url('wood')} stroke="#833628"/>
        <path d="M39 82 44 93" stroke="#5b2822" strokeWidth="4"/>
        <path d="M42 86 105 52M43 89 107 55" stroke="#ffe9bc" strokeWidth="1.2"/>
        <ellipse cx="86" cy="69" rx="7" ry="5" fill={url('wood')}/>
        <ellipse className={css.pick} cx="44" cy="79" rx="10" ry="7" fill={url('wood')} stroke="#c25b1e"/>
      </g>
      <path className={css.note} d="M97 29V12l14-3v15M97 16l14-3" stroke="#6552bf" strokeWidth="3" fill="none"/>
      <g className={css.note} fill="#6552bf"><ellipse cx="93" cy="29" rx="5" ry="4"/><ellipse cx="107" cy="24" rx="5" ry="4"/></g>
    </>}
    {scene==='storybook' && <>
      <path d="M28 68Q42 63 60 73Q78 63 92 68L90 97Q75 93 60 102Q43 93 30 97Z" fill={url('velvet')} stroke="#332764" strokeWidth="2"/>
      <path d="M32 64Q48 63 60 71Q72 63 88 64V92Q74 90 60 98Q46 90 32 92Z" fill={url('page')} stroke="#b78558"/>
      <path d="M60 72v24M38 73l15 3m-15 4 15 3m-15 4 10 2" stroke="#c58b57" strokeWidth="2"/>
      <path d="m75 71 3 6 7 1-5 5 1 6-6-3-6 3 1-6-5-5 7-1Z" fill="#e59624"/>
      <path className={css.leaf} d="M60 71Q72 60 87 61V90Q71 90 60 98Z" fill={url('page')} stroke="#dca86f"/>
      <path d="M28 79q14 5 4 10m60-10q-14 5-4 10" stroke="#f59228" strokeWidth="7" fill="none"/>
    </>}
    {scene==='pillow' && <g className={css.cuddle}>
      <path d="M29 68Q22 56 39 63Q59 58 78 63Q97 55 90 70Q95 83 90 91Q97 105 79 98Q60 104 39 98Q21 106 29 91Q24 80 29 68Z" stroke="#51468d" strokeWidth="2" fill={url('velvet')}/>
      <path d="M34 69Q59 62 85 69V93Q59 99 34 93Z" stroke="#ded4ff" strokeDasharray="2 3" fill="none"/>
      <path d="M63 68a13 13 0 1 0 10 18Q55 86 63 68" fill="#ffdb76"/>
      <path d="m73 68 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#fff6c5"/>
      <path d="M25 73Q26 84 40 84M95 73Q94 84 80 84" stroke="#c95823" strokeWidth="12" fill="none"/>
      <path d="M25 72Q26 82 40 82M95 72Q94 82 80 82" stroke="#ffb346" strokeWidth="9" fill="none"/>
    </g>}
  </g>
}
