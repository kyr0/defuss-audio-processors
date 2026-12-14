var s=(e)=>440*2**((e-69)/12),y=(e)=>69+12*Math.log2(e/440),n=(e)=>20*Math.log10(Math.max(0.000001,Math.abs(e))),S=(e)=>10**(e/20),Q=(e)=>0.5+15.5*e**3,ae=(e)=>Math.cbrt(Math.max(0,e-0.5)/15.5),et=(e)=>-3+27*e,Ct=(e)=>Math.min(1,Math.max(0,(e+3)/27));
export{s,y,n,S,Q,ae,et,Ct};
