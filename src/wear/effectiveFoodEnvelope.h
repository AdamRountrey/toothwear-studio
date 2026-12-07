/* Effective local food support, not a mass/fragment transport model.
 *
 * Units: t, delta, kappa in mm; E, P, Wv in N/mm^2 (MPa).
 * Wv is effective work per REFERENCE FOOD VOLUME. It is not the tensile
 * fracture energy of leaf tissue, even though Wv*t has units N/mm.
 *
 * Monotone loading is a triangular traction/compression envelope: elastic
 * rise, linear support loss, then zero traction. One maximum-compression
 * history kappa gives irreversible damage and elastic secant unloading.
 * The scalar free energy is .5*(1-d)*(E/t)*positive(delta)^2 per area.
 * Thus damage dissipation is nonnegative and total full-release work is t*Wv.
 *
 * Preconditions are validated at the JS boundary: all finite, t,E,P > 0;
 * P <= E; P^2/(2E) <= Wv <= P/2. The lower equality is brittle release
 * immediately after the elastic peak. The upper equality releases at t.
 * There is no grid-spacing parameter or assumed fragment width here.
 *
 * IMPORTANT: the analytical dissipation helper is exact for this ONE scalar
 * spring. A coupled normal/shear law must integrate its own full undamaged
 * free energy as the damage-conjugate force, including lost shear storage.
 */
#ifndef EFFECTIVE_FOOD_ENVELOPE_H
#define EFFECTIVE_FOOD_ENVELOPE_H

static double effectivePeakCompression(double t,double E,double P){
    return t*P/E;
}

static double effectiveReleaseCompression(double t,double P,double Wv){
    return 2*t*Wv/P;
}

static double effectiveEnvelopePressure(double delta,double t,double E,double P,double Wv){
    if(delta<=0)return 0;
    const double peak=effectivePeakCompression(t,E,P);
    const double release=effectiveReleaseCompression(t,P,Wv);
    if(delta<=peak)return (E/t)*delta;
    if(delta>=release)return 0;
    return P*(release-delta)/(release-peak);
}

static double effectiveDamage(double kappa,double t,double E,double P,double Wv){
    if(kappa<=0)return 0;
    const double peak=effectivePeakCompression(t,E,P);
    if(kappa<=peak)return 0;
    const double release=effectiveReleaseCompression(t,P,Wv);
    if(kappa>=release)return 1;
    const double intact=P*(release-kappa)/((release-peak)*(E/t)*kappa);
    return intact>=1?0:(intact<=0?1:1-intact);
}

/* Integral from zero to delta of the MONOTONE loading envelope, per area.
 * Unloading/reloading work must use the current damaged stiffness instead.
 */
static double effectiveEnvelopeWork(double delta,double t,double E,double P,double Wv){
    if(delta<=0)return 0;
    const double peak=effectivePeakCompression(t,E,P);
    const double release=effectiveReleaseCompression(t,P,Wv);
    if(delta<=peak)return .5*(E/t)*delta*delta;
    if(delta>=release)return t*Wv;
    const double distance=delta-peak;
    return .5*P*peak+P*distance*(1-.5*distance/(release-peak));
}

static double effectiveStoredEnergy(double delta,double kappa,double t,double E,double P,double Wv){
    if(delta<=0)return 0;
    return .5*(1-effectiveDamage(kappa,t,E,P,Wv))*(E/t)*delta*delta;
}

/* Cumulative scalar damage dissipation at maximum compression kappa.
 * This does not grow during unloading or reloading below that maximum.
 */
static double effectiveDamageDissipation(double kappa,double t,double E,double P,double Wv){
    if(kappa<=effectivePeakCompression(t,E,P))return 0;
    const double value=effectiveEnvelopeWork(kappa,t,E,P,Wv)-
        effectiveStoredEnergy(kappa,kappa,t,E,P,Wv);
    return value>0?value:0;
}

#endif
