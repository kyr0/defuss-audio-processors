var s=(e)=>440*2**((e-69)/12),w=(e)=>69+12*Math.log2(e/440),i=(e)=>20*Math.log10(Math.max(0.000001,Math.abs(e))),q=(e)=>10**(e/20),V=(e)=>0.5+15.5*e**3,te=(e)=>Math.cbrt(Math.max(0,e-0.5)/15.5),tt=(e)=>-3+27*e,wt=(e)=>Math.min(1,Math.max(0,(e+3)/27));
export{s,w,i,q,V,te,tt,wt};
