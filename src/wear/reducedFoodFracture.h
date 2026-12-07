/* Elastic ribbon in series with one localized, extrinsic cohesive crack.
 *
 * C=L/E is the elastic span compliance (mm/MPa); w is local crack opening.
 * T(w)=strength*(1-w/wc), wc=2*Gc/strength. Unloading/reloading follows the
 * secant through the largest prior opening. This separates whole-span elastic
 * extension from the traction-separation work that creates a fracture.
 *
 * All forces are tractions and all energies are PER RIBBON SECTION AREA:
 * MPa, mm and N/mm. Multiply by section mm^2 for N and N mm.
 * Fracture dissipation is .5*strength*wMax and reaches exactly Gc at rupture.
 * When C>=wc/strength the displacement-controlled softening branch is unstable.
 * The quasistatic jump consumes the remaining fracture work and reports surplus
 * elastic release separately. This release represents unresolved transient
 * motion/damping; it must never be converted into abrasive sliding exposure.
 *
 * Changing rest length is handled as a defined operator split: first change
 * C at fixed old extension, then advance extension at fixed new C. The signed
 * complianceWork is configurational/material-transfer work, not jaw work or
 * friction. Parameter changes to E, strength or Gc require a fresh history.
 *
 * Cohesive-law basis: Hillerborg et al. (1976),
 * doi:10.1016/0008-8846(76)90007-7. Linear secant unloading is the standard
 * irreversible cohesive idealization; these are effective food properties,
 * not a claim that real leaf fracture is isotropic or purely tensile.
 */
#ifndef REDUCED_FOOD_FRACTURE_H
#define REDUCED_FOOD_FRACTURE_H

typedef struct { double extension,compliance,maxOpening; } FractureState;
typedef struct {
    FractureState state;
    double traction,opening,damage,storedEnergy,oldStoredEnergy;
    double fractureDissipation,releaseDissipation,extensionWork,complianceWork;
    int snapped,valid;
} FractureResult;

static double fracturePositive(double x){return x>0?x:0;}
static double fractureMin(double a,double b){return a<b?a:b;}
static double fractureMax(double a,double b){return a>b?a:b;}

static double fractureSecant(double opening,double strength,double wc){
    return opening==0?0:opening/(strength*(wc-opening)/wc);
}
static double fractureStored(double extension,double C,double opening,double strength,double wc){
    if(opening>=wc)return 0;
    const double d=fracturePositive(extension);
    return .5*d*d/(C+fractureSecant(opening,strength,wc));
}

static FractureResult fractureAdvance(double extension,double restLength,double E,
        double strength,double Gc,FractureState old){
    FractureResult r={0};r.state=old;
    if(!(__builtin_isfinite(extension)&&__builtin_isfinite(restLength)&&restLength>0&&
        __builtin_isfinite(E)&&E>0&&__builtin_isfinite(strength)&&strength>0&&
        __builtin_isfinite(Gc)&&Gc>0&&__builtin_isfinite(old.extension)&&
        __builtin_isfinite(old.compliance)&&old.compliance>=0&&
        __builtin_isfinite(old.maxOpening)&&old.maxOpening>=0))return r;
    const double C=restLength/E,wc=2*Gc/strength,critical=wc/strength;
    if(!(__builtin_isfinite(C)&&C>0&&__builtin_isfinite(wc)&&wc>0)||old.maxOpening>wc)return r;
    double wm=old.maxOpening,previousC=old.compliance;
    const double d0=fracturePositive(old.extension),d=fracturePositive(extension);
    if(previousC==0){
        if(d0!=0||wm!=0)return r;
        previousC=C; // Fresh, unloaded material has no compliance-change work.
    }
    r.oldStoredEnergy=fractureStored(d0,previousC,wm,strength,wc);
    if(wm<wc){
        double peak=strength*(wc-wm)/wc,H=fractureSecant(wm,strength,wc);
        // Reject a history that was already beyond its loading envelope.
        if(d0>(previousC*peak+wm)*(1+1e-10)+1e-13)return r;
        const double initiationC=(d0-wm)/peak;
        if(C>=previousC||C>=initiationC){
            r.complianceWork=.5*d0*d0*(1/(C+H)-1/(previousC+H));
        }else{
            // Decreasing compliance can reach the cohesive envelope even at
            // fixed extension. Integrate -T^2/2 dC up to and after that event.
            r.complianceWork=.5*d0*d0*(1/(initiationC+H)-1/(previousC+H));
            if(d0>=wc){
                r.releaseDissipation+=.5*peak*fracturePositive(d0-wc);
                wm=wc;r.snapped=1;
            }else{
                const double a=wc-strength*initiationC,b=wc-strength*C;
                r.complianceWork+=-.5*strength*(wc-d0)*(wc-d0)*(1/b-1/a);
                wm=fractureMin(wc,fractureMax(wm,(d0-C*strength)/(1-C/critical)));
            }
        }
    }
    if(wm<wc){
        const double peak=strength*(wc-wm)/wc,H=fractureSecant(wm,strength,wc);
        const double threshold=C*peak+wm,stiffness=1/(C+H);
        if(d<=threshold){
            r.extensionWork=.5*stiffness*(d*d-d0*d0);
        }else{
            // The pre-peak force ramp is integrated exactly even when a jaw
            // step crosses the complete fracture event.
            r.extensionWork=.5*stiffness*(threshold*threshold-d0*d0);
            if(C>=critical){
                r.releaseDissipation+=.5*peak*fracturePositive(threshold-wc);
                wm=wc;r.snapped=1;
            }else{
                const double end=fractureMin(d,wc);
                const double endTraction=strength*(wc-end)/(wc-strength*C);
                r.extensionWork+=.5*(peak+endTraction)*(end-threshold);
                wm=end>=wc?wc:fractureMin(wc,fractureMax(wm,(end-C*strength)/(1-C/critical)));
            }
        }
    }
    r.state=(FractureState){d,C,wm};
    r.damage=wm/wc;
    if(wm<wc){
        const double H=fractureSecant(wm,strength,wc);
        r.traction=d/(C+H);r.opening=H*r.traction;
    }else r.opening=d;
    r.storedEnergy=.5*r.traction*d;
    r.fractureDissipation=.5*strength*(wm-old.maxOpening);
    r.valid=__builtin_isfinite(r.traction)&&__builtin_isfinite(r.storedEnergy)&&
        __builtin_isfinite(r.extensionWork)&&__builtin_isfinite(r.complianceWork)&&
        __builtin_isfinite(r.releaseDissipation)&&r.fractureDissipation>=0;
    return r;
}
#endif
